import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { QueueService } from '../queue/queue.service';
import { QUEUES, JOBS } from '../queue/queue.constants';
import { writeAudit } from '../common/audit';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  and,
  asc,
  eq,
  ne, isNull,
  kanbans, settings, KANBAN_PRINT_KEY, canPrintBeforeShipment,
  parts,
  picklistHeaders,
  picklistLines,
  plants,
  receiptHeaders,
  receiptLines,
  lte,
  sql,
  vendorParts,
  vendors,
  type Database,
} from '@ares/db';
import {
  formatKanbanQr,
  formatScanCode,
  orderSheetDisplayNo,
  summarizeDelivery,
  summarizeReceiptSheet,
} from '@ares/domain';
import { InjectDb } from '../db/db.module';
import { code128Png, qrPng, reactPdf } from './pdf-runtime';
import { picklistDocument } from './picklist-doc';
import { deliverySheetDocument } from './delivery-sheet-doc';
import { receiptSheetDocument } from './receipt-sheet-doc';
import { kanbanDocument } from './kanban-doc';
import { orderSheetCsv } from './order-sheet-csv';
import type {
  DeliverySheetData,
  DocKind,
  ReceiptSheetData,
  KanbanCardData, KanbanDocData,
  PicklistDocData,
  PicklistDocLine,
} from './document.types';
import { buildZip } from './zip';

/**
 * Render dan penyimpanan PDF picklist & kanban (F-23, F-24, F-27).
 *
 * Berkas disimpan di disk dan dibaca apa adanya saat dicetak ulang; tidak ada
 * render kedua. Selain hemat, ini juga menjaga dokumen tetap sama dengan yang
 * sudah dipegang supplier walaupun master (back number, rak, nama part)
 * berubah sesudah picklist terbit.
 */
@Injectable()
export class DocumentService {
  private readonly logger = new Logger(DocumentService.name);

  constructor(@InjectDb() private readonly db: Database, private readonly queue: QueueService) {}

  async setPrintTiming(value: 'ON_ISSUE' | 'AFTER_CONFIRMATION', userId: number) {
    await this.db.transaction(async (tx) => {
      const [old] = await tx.select().from(settings).where(eq(settings.key, KANBAN_PRINT_KEY)).for('update');
      await tx.insert(settings).values({ key: KANBAN_PRINT_KEY, value }).onDuplicateKeyUpdate({ set: { value } });
      await writeAudit(tx, 'TM_SETTING', KANBAN_PRINT_KEY, 'UPDATE', userId, { value: old?.value ?? null }, { value });
    });
    return { value };
  }

  // Revisi dan daftar ID membedakan cetakan awal, kiriman parsial, dan koreksi PPIC.
  private cardPath(no: string, revision: number, ids: string[]) {
    const version = createHash('sha256').update(JSON.stringify(ids)).digest('hex');
    return join(this.dir(), no + '-r' + revision + '-kanban-' + version + '.pdf');
  }

  private async saveCards(doc: KanbanDocData) {
    if (!doc.cards.length) return;
    const path = this.cardPath(doc.picklistNo, doc.revision, doc.cards.map(c => c.kanbanId));
    if (existsSync(path)) return;
    const pdf = await reactPdf();
    const qr = new Map<string, Buffer>();
    for (const c of doc.cards) {
      qr.set(c.kanbanId, await qrPng(formatKanbanQr({ id: c.kanbanId, partNo: c.partNo, qtyPerBox: c.qtyPerBox })));
    }
    const bytes = await pdf.renderToBuffer(kanbanDocument(pdf, doc, qr));
    await mkdir(this.dir(), { recursive: true });
    const temp = path + '.' + randomUUID();
    try {
      await writeFile(temp, bytes);
      await rename(temp, path);
    } finally {
      await rm(temp, { force: true });
    }
  }

  async renderCards(picklistId: number) {
    const data = await this.dataFor(picklistId);
    if (data.status !== 'CANCELLED' && (data.shippedAt || await canPrintBeforeShipment(this.db))) {
      await this.saveCards(data.kanban);
    }
  }

  private dir(): string {
    return join(process.env.STORAGE_DIR ?? './storage', 'picklist');
  }

  /** Revisi ikut di nama berkas: unduhan revisi baru tidak boleh menimpa yang lama (F-25). */
  fileName(picklistNo: string, revision: number, kind: DocKind): string {
    const no = orderSheetDisplayNo(picklistNo, revision);
    if (kind === 'csv') return `${no}-order-sheet.csv`;
    const label = kind === 'picklist' ? 'order-sheet' : kind === 'delivery' ? 'delivery-sheet' : kind;
    return `${no}-${label}.pdf`;
  }

  /** Nama penyimpanan lama dipertahankan agar dokumen yang sudah dibuat tetap dapat dibaca. */
  private storageFileName(picklistNo: string, revision: number, kind: DocKind): string {
    return `${picklistNo}-r${revision}-${kind}.${kind === 'csv' ? 'csv' : 'pdf'}`;
  }

  private path(picklistNo: string, revision: number, kind: DocKind): string {
    return join(this.dir(), this.storageFileName(picklistNo, revision, kind));
  }

  /**
   * Dipanggil worker (JOBS.RENDER_PDF). Idempoten: menjalankan ulang job yang
   * sama hanya menimpa berkas dengan isi yang sama.
   */
  async enqueueMissingDocuments() {
    const pending = await this.db.select({ picklistId: picklistHeaders.id }).from(picklistHeaders)
      .where(and(eq(picklistHeaders.status, 'ISSUED'), isNull(picklistHeaders.pdfReadyAt)));
    for (const data of pending) await this.queue.add(QUEUES.DOCUMENT, JOBS.RENDER_PDF, data);
  }

  async render(picklistId: number): Promise<{ picklistNo: string; kanbanCount: number } | null> {
    const data = await this.dataFor(picklistId);

    /*
     * Order bisa dibatalkan sebelum job ini sempat jalan (Redis lambat, job
     * diulang). Tetap merendernya berbahaya: supplier mengunduh, mencetak,
     * mengirim barang, lalu setiap kartunya ditolak di gudang. Job ditandai
     * selesai tanpa mengisi PDF_READY_AT supaya layar tidak menawarkan unduhan.
     */
    if (data.status === 'CANCELLED') {
      this.logger.warn(`picklist ${data.picklist.picklistNo} sudah dibatalkan, PDF tidak dirender`);
      return null;
    }
    const pdf = await reactPdf();
    const sekarang = new Date();

    const barcode = await code128Png(
      formatScanCode({
        kind: 'PICKLIST',
        no: data.picklist.picklistNo,
        revision: data.picklist.revision,
      }),
    );
    const picklistQr = await qrPng(
      formatScanCode({
        kind: 'PICKLIST',
        no: data.picklist.picklistNo,
        revision: data.picklist.revision,
      }),
    );
    const isiPicklist = await pdf.renderToBuffer(picklistDocument(pdf, data.picklist, barcode, picklistQr, sekarang));
    const isiCsv = orderSheetCsv(data.picklist);

    await mkdir(this.dir(), { recursive: true });
    const { picklistNo, revision } = data.picklist;
    await writeFile(this.path(picklistNo, revision, 'picklist'), isiPicklist);
    if (data.shippedAt || await canPrintBeforeShipment(this.db)) await this.saveCards(data.kanban);
    await writeFile(this.path(picklistNo, revision, 'csv'), isiCsv);

    await this.db
      .update(picklistHeaders)
      .set({ pdfReadyAt: sekarang })
      .where(eq(picklistHeaders.id, picklistId));

    this.logger.log(
      `Dokumen ${picklistNo} rev ${revision} selesai: PDF ${isiPicklist.length}, CSV ${isiCsv.length} byte, ${data.kanban.cards.length} kartu`,
    );
    return { picklistNo, kanbanCount: data.kanban.cards.length };
  }

  /**
   * Delivery Sheet (F-30), dipanggil worker (JOBS.RENDER_DELIVERY_SHEET)
   * setelah konfirmasi kirim dan setiap koreksi PPIC (6.3.4). Barcode-nya
   * `ARES:D:<DO#>` — hanya barcode ini yang membuka sesi scan (F-34).
   * Idempoten: render ulang menimpa berkas dengan angka terbaru.
   */
  async renderDeliverySheet(picklistId: number): Promise<{ doNo: string } | null> {
    const data = await this.dataFor(picklistId);
    if (data.status === 'CANCELLED' || !data.shippedAt) {
      this.logger.warn('Order Sheet belum dikonfirmasi kirim, Delivery Sheet belum bisa dibuat');
      return null;
    }
    const { picklistNo, revision } = data.picklist;
    const ringkas = summarizeDelivery(data.picklist.lines.map((line, i) => ({
      boxOrdered: line.boxOrdered,
      boxShipped: data.boxShipped[i] ?? 0,
      usesKanban: line.usesKanban,
      qtyPerBox: line.qtyPerBox,
      sapPoNo: line.sapPoNo,
    })));
    const sheet: DeliverySheetData = {
      ...data.picklist,
      shippedAt: data.shippedAt,
      lines: data.picklist.lines.map((line, i) => ({ ...line, ...ringkas.lines[i]! })),
      poNumbers: ringkas.poNumbers,
      totalBoxShipped: ringkas.totalBoxShipped,
    };

    const kode = formatScanCode({ kind: 'DELIVERY', no: picklistNo, revision });
    const pdf = await reactPdf();
    const isi = await pdf.renderToBuffer(
      deliverySheetDocument(pdf, sheet, await code128Png(kode), await qrPng(kode), new Date()),
    );
    await mkdir(this.dir(), { recursive: true });
    await writeFile(this.path(picklistNo, revision, 'delivery'), isi);

    await this.saveCards(data.kanban);
    const doNo = orderSheetDisplayNo(picklistNo, revision);
    this.logger.log(`Delivery Sheet ${doNo} selesai: ${isi.length} byte, ${ringkas.totalBoxShipped} kanban`);
    return { doNo };
  }

  private receiptPath(receiptNo: string): string {
    return join(process.env.STORAGE_DIR ?? './storage', 'receipt', `${receiptNo}-receipt-sheet.pdf`);
  }

  /**
   * Receipt Sheet, dipanggil worker (JOBS.RENDER_RECEIPT_SHEET) setelah sesi
   * scan ditutup. Semua line Order Sheet ikut tercetak; line tanpa baris
   * receipt berarti 0 diterima. Idempoten: render ulang menimpa berkasnya.
   */
  async renderReceiptSheet(receiptId: number): Promise<{ receiptNo: string } | null> {
    const [receipt] = await this.db
      .select({
        receiptNo: receiptHeaders.receiptNo,
        picklistId: receiptHeaders.picklistId,
        status: receiptHeaders.status,
        closedAt: receiptHeaders.closedAt,
        note: receiptHeaders.note,
      })
      .from(receiptHeaders)
      .where(eq(receiptHeaders.id, receiptId))
      .limit(1);
    if (!receipt) throw new NotFoundException('Receipt tidak ditemukan');
    if (receipt.status !== 'CLOSED' || !receipt.closedAt) {
      this.logger.warn(`Receipt Sheet ${receipt.receiptNo} belum bisa dibuat`);
      return null;
    }

    const data = await this.dataFor(receipt.picklistId);
    const diterima = await this.db
      .select({ picklistLineId: receiptLines.picklistLineId, boxReceived: receiptLines.boxReceived, qtyReceived: receiptLines.pcsReceived })
      .from(receiptLines)
      .where(eq(receiptLines.receiptId, receiptId));
    const boxByLine = new Map(diterima.map((r) => [r.picklistLineId, r.boxReceived]));
    const qtyByLine = new Map(diterima.map((r) => [r.picklistLineId, r.qtyReceived]));
    const [urutan] = await this.db
      .select({ n: sql<number>`count(*)` })
      .from(receiptHeaders)
      .where(and(eq(receiptHeaders.picklistId, receipt.picklistId), lte(receiptHeaders.id, receiptId)));

    const ringkas = summarizeReceiptSheet(data.picklist.lines.map((line, i) => ({
      boxOrdered: line.boxOrdered,
      qtyPerBox: line.qtyPerBox,
      boxReceived: boxByLine.get(data.lineIds[i]!) ?? 0,
      qtyReceived: qtyByLine.get(data.lineIds[i]!) ?? 0,
      sapPoNo: line.sapPoNo,
    })));
    const sheet: ReceiptSheetData = {
      ...data.picklist,
      note: receipt.note,
      receiptNo: receipt.receiptNo,
      receivedAt: receipt.closedAt,
      shippedAt: data.shippedAt,
      repeatNo: Number(urutan?.n ?? 1),
      lines: data.picklist.lines.map((line, i) => ({ ...line, ...ringkas.lines[i]! })),
      poNumbers: ringkas.poNumbers,
      totalBoxReceived: ringkas.totalBoxReceived,
    };

    const pdf = await reactPdf();
    const isi = await pdf.renderToBuffer(
      receiptSheetDocument(pdf, sheet, await qrPng(receipt.receiptNo), new Date()),
    );
    const path = this.receiptPath(receipt.receiptNo);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, isi);
    this.logger.log(`Receipt Sheet ${receipt.receiptNo} selesai: ${isi.length} byte`);
    return { receiptNo: receipt.receiptNo };
  }

  /** Receipt Sheet untuk diunduh; receipt batal tidak boleh dicetak lagi (F-40). */
  async receiptSheetFile(receiptId: number, plantId: number | undefined): Promise<{ path: string; fileName: string }> {
    const [row] = await this.db
      .select({ receiptNo: receiptHeaders.receiptNo, status: receiptHeaders.status })
      .from(receiptHeaders)
      .where(and(eq(receiptHeaders.id, receiptId), (plantId == null ? undefined : eq(receiptHeaders.plantId, plantId))))
      .limit(1);
    if (!row) throw new NotFoundException('Receipt tidak ditemukan');
    if (row.status === 'OPEN') {
      throw new NotFoundException(`Receipt ${row.receiptNo} belum ditutup; Receipt Sheet terbit setelah sesi scan ditutup.`);
    }
    if (row.status === 'CANCELLED') {
      throw new NotFoundException(`Receipt ${row.receiptNo} sudah dibatalkan; Receipt Sheet tidak boleh dicetak lagi.`);
    }
    const path = this.receiptPath(row.receiptNo);
    if (!existsSync(path)) {
      throw new NotFoundException(`Receipt Sheet ${row.receiptNo} belum selesai dibuat. Coba lagi beberapa saat lagi.`);
    }
    return { path, fileName: `${row.receiptNo}-receipt-sheet.pdf` };
  }

  /**
   * Berkas untuk diunduh. Keberadaannya diperiksa SEBELUM stream dibuka —
   * error yang dilempar setelah header terkirim akan memutus unduhan di tengah
   * jalan tanpa pesan apa pun.
   */
  /**
   * Ketiga dokumen satu Order Sheet dalam satu ZIP (F-26).
   *
   * Supplier hampir selalu memerlukan ketiganya sekaligus — Order Sheet untuk
   * arsip, kanban untuk ditempel, CSV untuk sistemnya sendiri. Tiga tombol
   * berjejer memaksa tiga klik dan tiga dialog simpan; satu berkas cukup.
   *
   * Dibaca ke memori, bukan di-stream: ketiganya berukuran puluhan sampai
   * ratusan kilobyte dan ZIP memerlukan direktori pusat di akhir berkas.
   * Dokumen yang belum selesai dirender dilewati; kalau belum ada satu pun,
   * jawabannya 404 dengan pesan yang sama seperti unduhan satuan.
   */
  async bundle(
    picklistId: number,
    scope: number | null,
    plantId?: number,
  ): Promise<{ data: Buffer; fileName: string }> {
    const kinds: DocKind[] = ['picklist', 'kanban', 'csv', 'delivery'];
    const entries: Array<{ name: string; data: Buffer }> = [];
    let gagal: NotFoundException | null = null;

    for (const kind of kinds) {
      try {
        const { path, fileName } = await this.fileFor(picklistId, kind, scope, plantId);
        entries.push({ name: fileName, data: await readFile(path) });
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
        // Satu dokumen yang belum selesai dirender tidak menahan dua lainnya;
        // galatnya disimpan untuk dipakai bila ternyata tidak ada satu pun.
        gagal = error;
      }
    }
    if (entries.length === 0) throw gagal ?? new NotFoundException('Dokumen tidak ditemukan');

    // Nama arsip mengikuti nomor dokumen: `<nomor>-dokumen.zip`.
    const no = entries[0]!.name.replace(/-(order-sheet|kanban|delivery-sheet)\.(pdf|csv)$/, '');
    return { data: buildZip(entries), fileName: `${no}-dokumen.zip` };
  }

  async fileFor(
    picklistId: number,
    kind: DocKind,
    scope: number | null,
    plantId?: number,
  ): Promise<{ path: string; fileName: string }> {
    const [row] = await this.db
      .select({
        picklistNo: picklistHeaders.picklistNo,
        revision: picklistHeaders.revision,
        status: picklistHeaders.status,
        shippedAt: picklistHeaders.shippedAt,
        pdfReadyAt: picklistHeaders.pdfReadyAt,
      })
      .from(picklistHeaders)
      // Kondisi vendor ikut di WHERE yang sama dengan id: path berkas
      // diturunkan dari hasil query ini, jadi baris kosong berarti nama
      // berkasnya tidak pernah terbentuk — nama yang tertebak pun tidak
      // membuka apa pun (aturan repo 9).
      .where(
        and(
          eq(picklistHeaders.id, picklistId),
          scope ? eq(picklistHeaders.vendorId, scope) : undefined,
          plantId ? eq(picklistHeaders.plantId, plantId) : undefined,
        ),
      )
      .limit(1);
    if (!row) throw new NotFoundException('Order Sheet tidak ditemukan');
    if (row.status === 'CANCELLED') {
      throw new NotFoundException(
        `Order Sheet ${row.picklistNo} sudah dibatalkan; dokumennya tidak boleh dicetak lagi.`,
      );
    }

    if (row.pdfReadyAt === null && (kind === 'picklist' || kind === 'csv')) {
      throw new NotFoundException('Dokumen sedang dibuat ulang. Silakan coba lagi sebentar.');
    }
    if (!row.shippedAt && !(await canPrintBeforeShipment(this.db))) {
      throw new NotFoundException('Dokumen bisa diunduh setelah konfirmasi kirim.');
    }
    if (kind === 'delivery' && !row.shippedAt) {
      throw new NotFoundException(
        `Delivery Sheet ${row.picklistNo} terbit setelah supplier mengonfirmasi pengiriman.`,
      );
    }

    let path = this.path(row.picklistNo, row.revision, kind);
    if (kind === 'kanban') {
      const cards = await this.cardsFor(picklistId, !!row.shippedAt);
      if (!cards.length) throw new NotFoundException('Tidak ada kanban untuk pengiriman ini.');
      path = this.cardPath(row.picklistNo, row.revision, cards.map(c => c.id));
      if (!existsSync(path)) {
        // Dokumen lama atau kebijakan baru diaktifkan. Jangan pernah memakai PDF lama tanpa versi.
        await this.queue.add(QUEUES.DOCUMENT, JOBS.RENDER_KANBAN, { picklistId }, {
          jobId: 'cards-' + picklistId, removeOnComplete: true, removeOnFail: true,
        });
      }
    }
    if (!existsSync(path)) {
      const label = { picklist: 'Order Sheet', kanban: 'kanban', csv: 'CSV', delivery: 'Delivery Sheet' }[kind];
      throw new NotFoundException(
        `${label} untuk ${row.picklistNo} belum selesai dibuat. Coba lagi beberapa saat lagi.`,
      );
    }
    return { path, fileName: this.fileName(row.picklistNo, row.revision, kind) };
  }

  /**
   * Data cetak kedua dokumen dalam tiga query.
   *
   * ponytail: query sendiri, bukan memakai PicklistService.get(), karena
   * dokumen butuh kolom yang tidak dipakai layar (alamat supplier, pabrik
   * tujuan, UOM, tipe box) dan layar tidak perlu ikut menanggung join-nya.
   */
  private async cardsFor(picklistId: number, confirmed: boolean) {
    const rows = await this.db.select({
      boxShipped: picklistLines.boxShipped, id: kanbans.id, picklistLineId: kanbans.picklistLineId, serial: kanbans.serial,
    }).from(kanbans)
      .innerJoin(picklistLines, eq(kanbans.picklistLineId, picklistLines.id))
      .where(and(eq(picklistLines.picklistId, picklistId), eq(picklistLines.usesKanban, true),
        ne(kanbans.status, 'CANCELLED'), confirmed ? ne(kanbans.status, 'PRINTED') : undefined))
      .orderBy(asc(picklistLines.id), asc(kanbans.serial));
    if (!confirmed) return rows;
    const counts = new Map<number, number>();
    return rows.filter(row => {
      const count = (counts.get(row.picklistLineId) ?? 0) + 1;
      counts.set(row.picklistLineId, count);
      return count <= (row.boxShipped ?? 0);
    });
  }

  private async dataFor(picklistId: number) {
    const [header] = await this.db
      .select({
        picklistNo: picklistHeaders.picklistNo,
        revision: picklistHeaders.revision,
        type: picklistHeaders.type,
        status: picklistHeaders.status,
        shippedAt: picklistHeaders.shippedAt,
        cycle: picklistHeaders.cycle,
        cutoffAt: picklistHeaders.cutoffAt,
        deliveryDate: picklistHeaders.deliveryDate,
        arrivalTime: picklistHeaders.arrivalTime,
        note: picklistHeaders.note,
        vehicleNo: picklistHeaders.vehicleNo,
        vendorName: vendors.name,
        sapVendorNo: vendors.sapVendorNo,
        vendorAddress: vendors.address,
        vendorScheduleCode: vendors.scheduleCode,
        truckStation: vendors.truckStation,
        plantCode: plants.code,
        plantName: plants.name,
      })
      .from(picklistHeaders)
      .innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id))
      .innerJoin(plants, eq(picklistHeaders.plantId, plants.id))
      .where(eq(picklistHeaders.id, picklistId))
      .limit(1);
    if (!header) throw new NotFoundException('Order Sheet tidak ditemukan');

    const lineRows = await this.db
      .select({
        id: picklistLines.id,
        partNo: parts.partNo,
        partName: parts.name,
        sapMaterialNo: parts.sapMaterialNo,
        uom: parts.uom,
        backNo: vendorParts.backNo,
        rack: vendorParts.rack,
        boxType: vendorParts.boxType,
        qtyPerBox: picklistLines.qtyPerBox,
        usesKanban: picklistLines.usesKanban,
        boxOrdered: picklistLines.boxOrdered,
        boxShipped: picklistLines.boxShipped,
        pcs: picklistLines.pcs,
        sapPoNo: picklistLines.sapPoNo,
        sapPoItem: picklistLines.sapPoItem,
      })
      .from(picklistLines)
      .innerJoin(vendorParts, eq(picklistLines.vendorPartId, vendorParts.id))
      .innerJoin(parts, eq(vendorParts.partId, parts.id))
      .where(eq(picklistLines.picklistId, picklistId))
      .orderBy(asc(picklistLines.id));

    // Kanban yang dibatalkan tidak ikut dicetak, dan rentang serial per baris
    // diambil dari daftar yang sama supaya tidak ada query keempat.
    const kanbanRows = await this.cardsFor(picklistId, !!header.shippedAt);

    const lines: PicklistDocLine[] = lineRows.map((l, i) => {
      const serial = kanbanRows.filter((k) => k.picklistLineId === l.id).map((k) => k.serial);
      return {
        no: i + 1,
        partNo: l.partNo,
        partName: l.partName,
        sapMaterialNo: l.sapMaterialNo,
        uom: l.uom,
        backNo: l.backNo,
        rack: l.rack,
        boxType: l.boxType,
        qtyPerBox: l.qtyPerBox,
        usesKanban: l.usesKanban,
        boxOrdered: l.boxOrdered,
        pcs: l.pcs,
        sapPoNo: l.sapPoNo,
        sapPoItem: l.sapPoItem,
        serialFrom: serial.length > 0 ? Math.min(...serial) : null,
        serialTo: serial.length > 0 ? Math.max(...serial) : null,
      };
    });

    const lineById = new Map(lineRows.map((l) => [l.id, l]));
    const cards: KanbanCardData[] = kanbanRows.map((k) => {
      const l = lineById.get(k.picklistLineId)!;
      return {
        kanbanId: k.id,
        serial: k.serial,
        partNo: l.partNo,
        partName: l.partName,
        supplierPartNo: l.sapMaterialNo,
        uom: l.uom,
        backNo: l.backNo,
        rack: l.rack,
        boxType: l.boxType,
        qtyPerBox: l.qtyPerBox,
      };
    });

    const { status, shippedAt, ...isiHeader } = header;
    const picklist: PicklistDocData = {
      ...isiHeader,
      sapVendorNo: isiHeader.sapVendorNo ?? '',
      lines,
      totalBox: lines.reduce((n, l) => n + (l.usesKanban ? l.boxOrdered : 0), 0),
      totalPcs: lines.reduce((n, l) => n + l.pcs, 0),
      totalKanban: cards.length,
    };

    return {
      status,
      shippedAt,
      /** BOX_SHIPPED dan ID line, urutan sama dengan `picklist.lines`. */
      boxShipped: lineRows.map((l) => l.boxShipped),
      lineIds: lineRows.map((l) => l.id),
      picklist,
      kanban: {
        picklistNo: header.picklistNo,
        revision: header.revision,
        cycle: header.cycle,
        cutoffAt: header.cutoffAt,
        deliveryDate: header.deliveryDate,
        arrivalTime: header.arrivalTime,
        vendorName: header.vendorName,
        sapVendorNo: header.sapVendorNo ?? '',
        plantCode: header.plantCode,
        plantName: header.plantName,
        truckStation: header.truckStation,
        cards,
      },
    };
  }
}
