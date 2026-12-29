import { packagingFixture } from '../sap/packaging.fixture';
import 'reflect-metadata';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  getDb,
  closeDb,
  eq,
  and,
  inArray,
  asc,
  desc,
  sql,
  plants,
  users,
  vendors,
  parts,
  vendorParts,
  vendorCutoffs,
  poHeaders,
  poLines,
  picklistHeaders,
  picklistLines,
  kanbans,
  kanbanEvents,
  receiptHeaders,
  receiptLines,
  scanEvents,
  stockMutations,
  sapOutbox,
  auditLogs,
  poItemUsage,
} from '@ares/db';
import { formatScanCode } from '@ares/domain';
import { ReceivingService } from './receiving.service';
import { PicklistService } from '../picklist/picklist.service';
import { SapOutboxService } from '../sap/sap-outbox.service';
import { SapWriterService } from '../sap/sap-writer.service';
import { FakeSapGateway } from '../sap/sap.gateway';
import { SequenceService } from '../common/sequence.service';
import type { QueueService } from '../queue/queue.service';
import { NotifyService } from '../notify/notify.service';

/**
 * Alur F-34–F-38 + 6.5.3 terhadap DB `ares` lokal: terbit picklist → buka sesi
 * → scan → tutup → outbox GR. Data uji ber-stamp unik, dihapus di afterAll.
 */
const db = getDb();
const queue = { add: async () => 'test' } as unknown as QueueService;
const sequence = new SequenceService();
const picklists = new PicklistService(db, sequence, queue, new NotifyService(db, queue), packagingFixture);
const receiving = new ReceivingService(db, sequence, queue, picklists);
const outbox = new SapOutboxService(db);
const writer = new SapWriterService(db, new FakeSapGateway());
const stamp = Date.now().toString().slice(-10);

let actor: { userId: number; plantId: number };
let plantCode: string;
let vendorId: number;
let partA: number;
let partB: number;
let vpA: number;
let vpB: number;

const kanbanCode = (id: string) => formatScanCode({ kind: 'KANBAN', id });
/** F-34: sesi dibuka dengan barcode Delivery Sheet, bukan Order Sheet. */
const picklistCode = (no: string) => formatScanCode({ kind: 'DELIVERY', no, revision: 0 });

/**
 * Picklist manual dengan kanban terurut per serial; [lineIdx][boxIdx].
 * Default langsung dikonfirmasi kirim penuh, karena Delivery Sheet yang
 * membuka sesi scan baru terbit setelah konfirmasi (F-30).
 */
async function issue(lines: Array<{ vendorPartId: number; boxes: number }>, ship = true, deliveryDate = '2026-09-25') {
  const out = await picklists.issueManual({ vendorId, deliveryDate, lines }, actor);
  const detail = await picklists.get(out.id, null);
  if (ship) {
    await picklists.markDownloaded(out.id, vendorId, actor.plantId);
    await picklists.confirmShipment(
      out.id,
      { lines: detail.lines.map((l) => ({ picklistLineId: l.id, boxShipped: l.boxOrdered })) },
      { vendorId, userId: actor.userId, plantId: actor.plantId },
    );
  }
  return {
    id: out.id,
    picklistNo: out.picklistNo,
    lines: detail.lines.map((l) => ({ id: l.id, kanbanIds: l.kanbans.map((k) => k.id) })),
  };
}

beforeAll(async () => {
  const [plant] = await db.select({ id: plants.id, code: plants.code }).from(plants).where(eq(plants.code, 'UNIT')).limit(1);
  const [user] = await db.select({ id: users.id }).from(users).limit(1);
  if (!plant || !user)
    throw new Error('Jalankan `pnpm db:seed` dulu: butuh satu pabrik dan satu user');
  actor = { userId: user.id, plantId: plant.id };
  plantCode = plant.code;

  vendorId = (
    await db
      .insert(vendors)
      .values({ sapVendorNo: `R${stamp}`, plantId: actor.plantId, name: 'Supplier receiving' })
      .$returningId()
  )[0]!.id;
  partA = (
    await db
      .insert(parts)
      .values({ sapMaterialNo: `RA-${stamp}`, partNo: `RA-${stamp}`, name: 'Part RA' })
      .$returningId()
  )[0]!.id;
  partB = (
    await db
      .insert(parts)
      .values({ sapMaterialNo: `RB-${stamp}`, partNo: `RB-${stamp}`, name: 'Part RB' })
      .$returningId()
  )[0]!.id;
  vpA = (
    await db
      .insert(vendorParts)
      .values({ partId: partA, vendorId, qtyPerBox: 100, backNo: 'RA-1' })
      .$returningId()
  )[0]!.id;
  vpB = (
    await db
      .insert(vendorParts)
      .values({ partId: partB, vendorId, qtyPerBox: 50, backNo: 'RB-1' })
      .$returningId()
  )[0]!.id;
  await db
    .insert(vendorCutoffs)
    .values({ vendorId, arrivalTime: '14:00:00' });
  const poId = (
    await db
      .insert(poHeaders)
      .values({ sapPoNo: `46${stamp}`, vendorId, validFrom: '2026-09-01', validTo: '2026-09-30' })
      .$returningId()
  )[0]!.id;
  await db.insert(poLines).values([
    { poId, item: '00010', partId: partA, openQty: 1_000_000, syncedAt: new Date() },
    { poId, item: '00020', partId: partB, openQty: 1_000_000, syncedAt: new Date() },
  ]);
});

afterAll(async () => {
  const pls = await db
    .select({ id: picklistHeaders.id })
    .from(picklistHeaders)
    .where(eq(picklistHeaders.vendorId, vendorId));
  const plIds = pls.map((p) => p.id);
  if (plIds.length > 0) {
    await db.delete(sapOutbox).where(and(eq(sapOutbox.sourceTable, 'TT_PICKLIST_H'), inArray(sapOutbox.sourceId, plIds)));
    const rcs = await db
      .select({ id: receiptHeaders.id })
      .from(receiptHeaders)
      .where(inArray(receiptHeaders.picklistId, plIds));
    const rcIds = rcs.map((r) => r.id);
    if (rcIds.length > 0) {
      await db.delete(auditLogs).where(and(eq(auditLogs.entity, 'TT_RECEIPT_H'),
        inArray(auditLogs.entityId, rcIds.map(String))));
      const outboxRows = await db.select({ id: sapOutbox.id }).from(sapOutbox)
        .where(and(eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), inArray(sapOutbox.sourceId, rcIds)));
      if (outboxRows.length > 0) await db.delete(auditLogs)
        .where(and(eq(auditLogs.entity, 'TT_SAP_OUTBOX'),
          inArray(auditLogs.entityId, outboxRows.map((row) => String(row.id)))));
      await db
        .delete(sapOutbox)
        .where(and(eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), inArray(sapOutbox.sourceId, rcIds)));
      await db.delete(scanEvents).where(inArray(scanEvents.sessionId, rcIds));
    }
    await db.delete(auditLogs).where(and(eq(auditLogs.entity, 'TT_PICKLIST_H'),
      inArray(auditLogs.entityId, plIds.map(String))));
    await db.delete(stockMutations).where(inArray(stockMutations.partId, [partA, partB]));
    const lines = await db
      .select({ id: picklistLines.id })
      .from(picklistLines)
      .where(inArray(picklistLines.picklistId, plIds));
    const lineIds = lines.map((l) => l.id);
    if (lineIds.length > 0) {
      const ks = await db
        .select({ id: kanbans.id })
        .from(kanbans)
        .where(inArray(kanbans.picklistLineId, lineIds));
      const kIds = ks.map((k) => k.id);
      if (kIds.length > 0) {
        await db.delete(kanbanEvents).where(inArray(kanbanEvents.kanbanId, kIds));
        await db.delete(kanbans).where(inArray(kanbans.id, kIds));
      }
    }
    if (rcIds.length > 0) await db.delete(receiptHeaders).where(inArray(receiptHeaders.id, rcIds)); // line ikut
    await db.delete(picklistHeaders).where(inArray(picklistHeaders.id, plIds));
  }
  await db.delete(poHeaders).where(eq(poHeaders.vendorId, vendorId));
  await db.delete(vendorParts).where(eq(vendorParts.vendorId, vendorId));
  await db.delete(vendors).where(eq(vendors.id, vendorId));
  await db.delete(parts).where(inArray(parts.id, [partA, partB]));
  await closeDb();
});

/** Stok WH part A = SUM(DELTA_PCS); tidak ada tabel saldo (aturan repo 7). */
async function stokPartA(): Promise<number> {
  const [row] = await db
    .select({ pcs: sql<number>`COALESCE(SUM(${stockMutations.deltaPcs}), 0)` })
    .from(stockMutations)
    .where(eq(stockMutations.partId, partA));
  return Number(row?.pcs ?? 0);
}

describe('sesi scan: buka → 5 scan (1 dobel, 1 picklist lain) → tutup → outbox GR', () => {

  it('menjalankan alur lengkap dan hasilnya konsisten di semua tabel', async () => {
    // Picklist A: 3 box RA (100/box) + 2 box RB (50/box). Picklist B: umpan kanban asing.
    const A = await issue([
      { vendorPartId: vpA, boxes: 3 },
      { vendorPartId: vpB, boxes: 2 },
    ]);
    const B = await issue([{ vendorPartId: vpA, boxes: 1 }], false);
    const [a1, a2] = A.lines[0]!.kanbanIds;
    const [b1] = A.lines[1]!.kanbanIds;
    const foreign = B.lines[0]!.kanbanIds[0]!;

    // ── buka ──
    const sesi = await receiving.open(picklistCode(A.picklistNo), actor);
    expect(sesi.receiptNo).toMatch(/^RCP-\d{6}-\d{4}$/);
    expect(sesi.publicId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    await expect(receiving.resolveId(sesi.publicId, actor.plantId)).resolves.toBe(sesi.id);
    // URL numerik lama tetap diterima selama masa transisi.
    await expect(receiving.resolveId(String(sesi.id), actor.plantId)).resolves.toBe(sesi.id);
    expect(sesi).toMatchObject({ status: 'OPEN', resumed: false, picklistNo: A.picklistNo });
    expect(sesi.totals).toEqual({ boxOrdered: 5, boxShipped: 5, boxScanned: 0 });
    // scan ulang barcode picklist → sesi yang sama (F-39), bukan sesi kedua
    const lagi = await receiving.open(picklistCode(A.picklistNo), actor);
    expect(lagi).toMatchObject({ id: sesi.id, resumed: true });

    // ── 5 scan ──
    const s1 = await receiving.scan(sesi.id, kanbanCode(a1!), actor);
    // sudah dikonfirmasi supplier → kanban SHIPPED → diterima tanpa penanda otomatis
    expect(s1).toMatchObject({ result: 'OK', autoShipped: false, kanbanSerial: 1 });
    expect(s1.line).toMatchObject({ id: A.lines[0]!.id, boxOrdered: 3, boxScanned: 1 });

    const s2 = await receiving.scan(sesi.id, kanbanCode(a2!), actor);
    expect(s2).toMatchObject({ result: 'OK' });
    expect(s2.line?.boxScanned).toBe(2);

    const s3 = await receiving.scan(sesi.id, kanbanCode(a2!), actor); // dobel
    expect(s3.result).toBe('DUPLICATE');
    expect(s3.message).toMatch(/^Sudah diterima \d{2}:\d{2}$/);
    expect(s3.line?.boxScanned).toBe(2);

    const s4 = await receiving.scan(sesi.id, kanbanCode(foreign), actor); // picklist lain
    expect(s4).toMatchObject({
      result: 'REJECTED',
      message: `Kanban Order Sheet ${B.picklistNo}-0`,
      line: null,
    });

    const s5 = await receiving.scan(sesi.id, kanbanCode(b1!), actor);
    // Format kartu supplier mereset serial ke 00001 untuk setiap part.
    expect(s5).toMatchObject({ result: 'OK', kanbanSerial: 1 });

    const s6 = await receiving.scan(sesi.id, 'BUKAN-KODE-ARES', actor);
    expect(s6).toMatchObject({ result: 'REJECTED', message: 'Kode tidak dikenal' });

    // TT_SCAN_EVENT: dobel tidak menggandakan (F-38); yang ditolak tetap tercatat
    const events = await db
      .select({ code: scanEvents.code, result: scanEvents.result })
      .from(scanEvents)
      .where(eq(scanEvents.sessionId, sesi.id))
      .orderBy(asc(scanEvents.id));
    expect(events.map((e) => e.result)).toEqual(['OK', 'OK', 'REJECTED', 'OK', 'REJECTED']);

    const progress = await receiving.get(sesi.id);
    expect(progress.totals.boxScanned).toBe(3);
    expect(progress.lines.map((l) => l.boxScanned)).toEqual([2, 1]);

    // ── tutup: 2 kanban belum datang → alasan wajib ──
    await expect(receiving.close(sesi.id, undefined, actor)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    const closed = await receiving.close(sesi.id, 'Truk datang kurang 2 box', actor);
    expect(closed).toMatchObject({
      picklistStatus: 'PARTIAL',
      missingCount: 2,
      receiptNo: sesi.receiptNo,
    });

    // Box kurang saat diterima → Order Sheet recovery (RR+1) terbit otomatis.
    expect(closed.recovery).toMatchObject({ revision: 1, lineCount: 2 });
    expect(closed.recoveryError).toBeNull();
    const [rec] = await db
      .select({ id: picklistHeaders.id, status: picklistHeaders.status })
      .from(picklistHeaders)
      .where(and(eq(picklistHeaders.picklistNo, A.picklistNo), eq(picklistHeaders.revision, 1)));
    expect(rec?.status).toBe('ISSUED');
    const recLines = await db
      .select({ boxOrdered: picklistLines.boxOrdered })
      .from(picklistLines)
      .where(eq(picklistLines.picklistId, rec!.id))
      .orderBy(asc(picklistLines.id));
    expect(recLines.map((l) => l.boxOrdered)).toEqual([1, 1]);
    // F-19: kurang terima tidak dihitung dobel. A dikirim 3+2 box, diterima
    // 2 box (200) + 1 box (50), recovery 1+1 box; B (1 box, belum kirim) = 100.
    const usage = await poItemUsage(db, [`46${stamp}`]);
    expect([usage.get(`46${stamp}:00010`), usage.get(`46${stamp}:00020`)]).toEqual([200 + 100 + 100, 50 + 50]);
    const recKanban = await db
      .select({ status: kanbans.status })
      .from(kanbans)
      .innerJoin(picklistLines, eq(kanbans.picklistLineId, picklistLines.id))
      .where(eq(picklistLines.picklistId, rec!.id));
    expect(recKanban.map((k) => k.status)).toEqual(['PRINTED', 'PRINTED']);

    // picklist: SHIPPED (konfirmasi supplier) → PARTIAL
    const [pl] = await db.select().from(picklistHeaders).where(eq(picklistHeaders.id, A.id));
    expect(pl?.status).toBe('PARTIAL');
    const lines = await db
      .select({ boxReceived: picklistLines.boxReceived, status: picklistLines.status })
      .from(picklistLines)
      .where(eq(picklistLines.picklistId, A.id))
      .orderBy(asc(picklistLines.id));
    expect(lines).toEqual([
      { boxReceived: 2, status: 'OPEN' },
      { boxReceived: 1, status: 'OPEN' },
    ]);

    // kanban: 3 RECEIVED tinggal di order asal; 2 yang belum datang pindah ke
    // Order Sheet recovery dan kembali PRINTED supaya bisa discan lagi.
    const ks = await db
      .select({ status: kanbans.status, receiptId: kanbans.receiptId })
      .from(kanbans)
      .innerJoin(picklistLines, eq(kanbans.picklistLineId, picklistLines.id))
      .where(eq(picklistLines.picklistId, A.id))
      .orderBy(asc(picklistLines.id), asc(kanbans.serial));
    expect(ks.map((k) => k.status)).toEqual(['RECEIVED', 'RECEIVED', 'RECEIVED']);
    expect(ks.filter((k) => k.status === 'RECEIVED').every((k) => k.receiptId === sesi.id)).toBe(
      true,
    );
    const [fk] = await db
      .select({ status: kanbans.status })
      .from(kanbans)
      .where(eq(kanbans.id, foreign));
    expect(fk?.status).toBe('PRINTED');

    // TT_RECEIPT_L: pcs per line
    const rl = await db
      .select({
        picklistLineId: receiptLines.picklistLineId,
        boxReceived: receiptLines.boxReceived,
        pcsReceived: receiptLines.pcsReceived,
      })
      .from(receiptLines)
      .where(eq(receiptLines.receiptId, sesi.id))
      .orderBy(asc(receiptLines.id));
    expect(rl).toEqual([
      { picklistLineId: A.lines[0]!.id, boxReceived: 2, pcsReceived: 200 },
      { picklistLineId: A.lines[1]!.id, boxReceived: 1, pcsReceived: 50 },
    ]);

    // TT_STOCK_MUTATION: satu RECEIPT per receipt line (6.5.4)
    const sm = await db
      .select({
        partId: stockMutations.partId,
        deltaPcs: stockMutations.deltaPcs,
        type: stockMutations.type,
        refTable: stockMutations.refTable,
      })
      .from(stockMutations)
      .where(inArray(stockMutations.partId, [partA, partB]))
      .orderBy(asc(stockMutations.id));
    expect(sm).toEqual([
      { partId: partA, deltaPcs: 200, type: 'RECEIPT', refTable: 'TT_RECEIPT_L' },
      { partId: partB, deltaPcs: 50, type: 'RECEIPT', refTable: 'TT_RECEIPT_L' },
    ]);

    // sesi CLOSED, tidak bisa discan/ditutup lagi
    await expect(receiving.scan(sesi.id, kanbanCode(a1!), actor)).rejects.toBeInstanceOf(
      ConflictException,
    );
    await expect(receiving.close(sesi.id, 'lagi', actor)).rejects.toBeInstanceOf(ConflictException);

    // ── outbox GR: satu baris per receipt CLOSED, idempoten ──
    const c1 = await outbox.collect();
    expect(c1.dikumpulkan).toBeGreaterThanOrEqual(1);
    const rows = await db
      .select()
      .from(sapOutbox)
      .where(and(eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, sesi.id)));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      docType: 'GR',
      movementType: '101',
      idempotencyKey: sesi.receiptNo,
      status: 'PENDING',
    });
    expect(rows[0]!.payload).toMatchObject({
      docType: 'GR',
      idempotencyKey: sesi.receiptNo,
      plant: plantCode,
      sloc: 'WH00',
      deliveryNote: A.picklistNo,
      vendorName: 'Supplier receiving',
      bin: 1,
      // Box kurang → recovery: header GR ditandai kiriman susulan dengan tanggal recovery.
      retribe: true,
      retribeDate: (await db.select({ d: picklistHeaders.deliveryDate }).from(picklistHeaders)
        .where(eq(picklistHeaders.id, closed.recovery!.id)))[0]!.d,
      items: [
        { poNo: `46${stamp}`, poItem: '00010', material: `RA-${stamp}`, qty: 200, uom: 'PC' },
        { poNo: `46${stamp}`, poItem: '00020', material: `RB-${stamp}`, qty: 50, uom: 'PC' },
      ],
    });
    expect((rows[0]!.payload as { postingDate: string }).postingDate).toMatch(
      /^\d{4}-\d{2}-\d{2}$/,
    );

    // putaran berikutnya tidak menggandakan
    await outbox.collect();
    const again = await db
      .select({ id: sapOutbox.id })
      .from(sapOutbox)
      .where(and(eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, sesi.id)));
    expect(again).toHaveLength(1);
  });

  it('semua kanban discan → COMPLETE tanpa alasan; sesi baru pada picklist COMPLETE ditolak', async () => {
    const C = await issue([{ vendorPartId: vpA, boxes: 1 }]);
    const sesi = await receiving.open(picklistCode(C.picklistNo), actor);
    await receiving.scan(sesi.id, kanbanCode(C.lines[0]!.kanbanIds[0]!), actor);
    const closed = await receiving.close(sesi.id, undefined, actor);
    expect(closed).toMatchObject({ picklistStatus: 'COMPLETE', missingCount: 0 });

    const [line] = await db
      .select({ status: picklistLines.status, boxReceived: picklistLines.boxReceived })
      .from(picklistLines)
      .where(eq(picklistLines.picklistId, C.id));
    expect(line).toEqual({ status: 'RECEIVED', boxReceived: 1 });

    await expect(receiving.open(picklistCode(C.picklistNo), actor)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('order asal selesai lewat recovery, dan kembali sebagian bila penerimaan recovery dibatalkan', async () => {
    const order = await issue([{ vendorPartId: vpA, boxes: 3 }]);
    const cards = order.lines[0]!.kanbanIds;
    const statusOf = async () => Object.fromEntries((await db
      .select({ revision: picklistHeaders.revision, status: picklistHeaders.status }).from(picklistHeaders)
      .where(eq(picklistHeaders.picklistNo, order.picklistNo))).map((row) => [row.revision, row.status]));
    const receive = async (revision: number, ids: string[], reason?: string) => {
      const session = await receiving.open(formatScanCode({ kind: 'DELIVERY', no: order.picklistNo, revision }), actor);
      for (const id of ids) await receiving.scan(session.id, kanbanCode(id), actor);
      return receiving.close(session.id, reason, actor);
    };
    const ship = async (id: number) => {
      const detail = await picklists.get(id, null);
      await picklists.markDownloaded(id, vendorId, actor.plantId);
      await picklists.confirmShipment(id,
        { lines: detail.lines.map((l) => ({ picklistLineId: l.id, boxShipped: l.boxOrdered })) },
        { vendorId, userId: actor.userId, plantId: actor.plantId });
    };

    const first = await receive(0, [cards[0]!], 'Dua box belum datang');
    expect(await statusOf()).toEqual({ 0: 'PARTIAL', 1: 'ISSUED' });
    await ship(first.recovery!.id);
    const second = await receive(1, [cards[1]!], 'Satu box masih kurang');
    expect(await statusOf()).toEqual({ 0: 'PARTIAL', 1: 'PARTIAL', 2: 'ISSUED' });
    await ship(second.recovery!.id);
    expect(await statusOf()).toEqual({ 0: 'PARTIAL', 1: 'PARTIAL', 2: 'SHIPPED' });
    const last = await receive(2, [cards[2]!]);
    expect(await statusOf()).toEqual({ 0: 'RECOVERED', 1: 'RECOVERED', 2: 'COMPLETE' });
    await expect(receive(0, [])).rejects.toThrow('tidak bisa diterima');

    await receiving.cancel(last.id, 'Salah scan', actor);
    expect(await statusOf()).toEqual({ 0: 'PARTIAL', 1: 'PARTIAL', 2: 'SHIPPED' });
    await receive(2, [cards[2]!]);
    expect(await statusOf()).toEqual({ 0: 'RECOVERED', 1: 'RECOVERED', 2: 'COMPLETE' });
    const audit = await db.select({ action: auditLogs.action }).from(auditLogs)
      .where(and(eq(auditLogs.entity, 'TT_PICKLIST_H'), eq(auditLogs.entityId, String(order.id)),
        inArray(auditLogs.action, ['RECOVERED', 'RECOVERY_REOPENED']))).orderBy(asc(auditLogs.id));
    expect(audit.map((row) => row.action)).toEqual(['RECOVERED', 'RECOVERY_REOPENED', 'RECOVERED']);
  });

  describe('pembatalan dan penerbitan ulang recovery dari penerimaan', () => {
    const statusOf = async (no: string) => Object.fromEntries((await db
      .select({ revision: picklistHeaders.revision, status: picklistHeaders.status }).from(picklistHeaders)
      .where(eq(picklistHeaders.picklistNo, no))).map((row) => [row.revision, row.status]));
    const kanbanOf = async (id: string) => (await db.select({ status: kanbans.status, lineId: kanbans.picklistLineId })
      .from(kanbans).where(eq(kanbans.id, id)))[0];
    const receivePartly = async (order: Awaited<ReturnType<typeof issue>>, count: number) => {
      const session = await receiving.open(picklistCode(order.picklistNo), actor);
      for (const id of order.lines[0]!.kanbanIds.slice(0, count)) await receiving.scan(session.id, kanbanCode(id), actor);
      return { session, closed: await receiving.close(session.id, 'Box belum datang', actor) };
    };

    it('batal penerimaan ikut membatalkan recovery-nya; kartunya kembali dan order bisa diterima lengkap', async () => {
      const order = await issue([{ vendorPartId: vpA, boxes: 3 }]);
      const cards = order.lines[0]!.kanbanIds;
      const { session, closed } = await receivePartly(order, 2);
      expect(closed.recovery?.revision).toBe(1);
      const moved = await kanbanOf(cards[2]!);
      expect(moved?.status).toBe('PRINTED');
      expect(moved?.lineId).not.toBe(order.lines[0]!.id);

      await receiving.cancel(session.id, 'Ternyata box ketiga ada', actor);
      expect(await statusOf(order.picklistNo)).toEqual({ 0: 'SHIPPED', 1: 'CANCELLED' });
      expect(await kanbanOf(cards[2]!)).toEqual({ status: 'SHIPPED', lineId: order.lines[0]!.id });

      const again = await receiving.open(picklistCode(order.picklistNo), actor);
      for (const id of cards) expect((await receiving.scan(again.id, kanbanCode(id), actor)).result).toBe('OK');
      expect((await receiving.close(again.id, undefined, actor)).recovery).toBeNull();
      expect(await statusOf(order.picklistNo)).toEqual({ 0: 'COMPLETE', 1: 'CANCELLED' });
    });

    it('penerimaan tidak bisa dibatalkan bila recovery-nya sudah dikirim supplier', async () => {
      const order = await issue([{ vendorPartId: vpA, boxes: 2 }]);
      const { session, closed } = await receivePartly(order, 1);
      const recovery = await picklists.get(closed.recovery!.id, null);
      await picklists.markDownloaded(recovery.id, vendorId, actor.plantId);
      await picklists.confirmShipment(recovery.id, { lines: recovery.lines.map((l) => ({ picklistLineId: l.id, boxShipped: l.boxOrdered })) },
        { vendorId, userId: actor.userId, plantId: actor.plantId });

      await expect(receiving.cancel(session.id, 'Salah tutup', actor)).rejects.toThrow('sudah dikirim supplier');
      expect(await statusOf(order.picklistNo)).toEqual({ 0: 'PARTIAL', 1: 'SHIPPED' });
      const [receipt] = await db.select({ status: receiptHeaders.status }).from(receiptHeaders).where(eq(receiptHeaders.id, session.id));
      expect(receipt?.status).toBe('CLOSED');
    });

    it.each([
      ['datang sebagian', 1],
      ['tidak datang sama sekali', 0],
    ])('PO habis dipakai order asal dan part %s → recovery tetap terbit otomatis', async (_kasus, diterima) => {
      const order = await issue([{ vendorPartId: vpA, boxes: 2 }]);
      const terpakai = async () => (await poItemUsage(db, [`46${stamp}`])).get(`46${stamp}:00010`)!;
      const setQtyPo = (openQty: number) => db.update(poLines).set({ openQty }).where(and(eq(poLines.partId, partA),
        inArray(poLines.poId, db.select({ id: poHeaders.id }).from(poHeaders).where(eq(poHeaders.sapPoNo, `46${stamp}`)))));
      const penuh = await terpakai();
      await setQtyPo(penuh);
      try {
        const { closed } = await receivePartly(order, diterima);
        expect(closed.recoveryError).toBeNull();
        expect(closed.recovery).toMatchObject({ revision: 1, lineCount: 1 });
        // Diterima + recovery = qty order asal: PO tidak terhitung dobel.
        expect(await terpakai()).toBe(penuh);
      } finally {
        await setQtyPo(1_000_000);
      }
    });

    it('recovery yang gagal terbit disimpan, lalu diterbitkan PPIC setelah PO bulan kirimnya ada', async () => {
      // Recovery jatuh 1 Oktober, sedangkan PO uji hanya September.
      const order = await issue([{ vendorPartId: vpA, boxes: 2 }], true, '2026-09-30');
      const cards = order.lines[0]!.kanbanIds;
      const { session, closed } = await receivePartly(order, 1);
      expect(closed.recovery).toBeNull();
      expect(closed.recoveryError).toContain('PO bulan 2026-10');
      const pending = async () => (await db.select({ pending: receiptHeaders.recoveryPending, link: receiptHeaders.recoveryPicklistId })
        .from(receiptHeaders).where(eq(receiptHeaders.id, session.id)))[0];
      expect(await pending()).toEqual({ link: null, pending: { error: closed.recoveryError,
        items: [{ sourceLineId: order.lines[0]!.id, boxes: 1, kanbanIds: [cards[1]] }] } });

      // Diterbitkan belakangan → tanggal kirim paling cepat besok, dengan PO bulan itu.
      const besok = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date(Date.now() + 86_400_000));
      await expect(receiving.issueRecovery(session.id, actor)).rejects.toThrow(`PO bulan ${besok.slice(0, 7)}`);
      const [y, m] = besok.split('-').map(Number) as [number, number];
      const poId = (await db.insert(poHeaders).values({ sapPoNo: `47${stamp}`, vendorId, validFrom: `${besok.slice(0, 7)}-01`,
        validTo: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) }).$returningId())[0]!.id;
      await db.insert(poLines).values({ poId, item: '00010', partId: partA, openQty: 1_000_000, syncedAt: new Date() });

      const issued = await receiving.issueRecovery(session.id, actor);
      const recovery = await picklists.get(issued.id, null);
      expect(recovery).toMatchObject({ revision: 1, status: 'ISSUED', deliveryDate: besok });
      expect(recovery.lines[0]!.kanbans.map((k) => [k.id, k.status])).toEqual([[cards[1], 'PRINTED']]);
      expect(await pending()).toEqual({ link: issued.id, pending: null });
      await expect(receiving.issueRecovery(session.id, actor)).rejects.toThrow('Tidak ada recovery');
    });
  });

  it('barang rusak setelah diterima → order claim, stok turun lalu naik, tanpa GR', async () => {
    // Order asal diterima penuh dulu; claim baru boleh dibuat setelah itu.
    const asal = await issue([{ vendorPartId: vpA, boxes: 2 }]);
    const sesi = await receiving.open(picklistCode(asal.picklistNo), actor);
    for (const id of asal.lines[0]!.kanbanIds) await receiving.scan(sesi.id, kanbanCode(id), actor);
    await receiving.close(sesi.id, undefined, actor);

    const [asalLine] = await db
      .select({ id: picklistLines.id })
      .from(picklistLines)
      .where(eq(picklistLines.picklistId, asal.id));
    const stokSebelum = await stokPartA();

    const claim = await picklists.createClaim(
      asal.id,
      { reason: 'Karat di 1 box', lines: [{ picklistLineId: asalLine!.id, damagedBox: 1 }] },
      actor,
    );
    // Nomor claim: format order biasa dengan awalan claim-, urutan sendiri.
    expect(claim.picklistNo).toMatch(/^claim-[789]\d{11}$/);
    // Qty claim memakai satuan kanban; pcs ikut qty per box line asal (100).
    expect(claim.lines).toEqual([{ picklistLineId: asalLine!.id, boxOrdered: 1, pcs: 100 }]);
    // Barang rusak dikembalikan ke supplier → stok WH turun.
    expect(await stokPartA()).toBe(stokSebelum - 100);

    const [claimHeader] = await db
      .select({ type: picklistHeaders.type, claimOf: picklistHeaders.claimOfPicklistId })
      .from(picklistHeaders)
      .where(eq(picklistHeaders.id, claim.id));
    expect(claimHeader).toEqual({ type: 'CLAIM', claimOf: asal.id });

    // Box rusak tidak boleh melebihi sisa yang masih bisa diklaim (2 − 1 = 1).
    await expect(
      picklists.createClaim(
        asal.id,
        { reason: 'Klaim kedua kebanyakan', lines: [{ picklistLineId: asalLine!.id, damagedBox: 2 }] },
        actor,
      ),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);

    // Penerimaan barang pengganti tanpa scan.
    const [claimLine] = await db
      .select({ id: picklistLines.id })
      .from(picklistLines)
      .where(eq(picklistLines.picklistId, claim.id));
    const terima = await receiving.receiveClaim(
      claim.id,
      { lines: [{ picklistLineId: claimLine!.id, boxReceived: 1 }] },
      actor,
    );
    expect(terima).toMatchObject({ complete: true, picklistStatus: 'COMPLETE' });
    expect(await stokPartA()).toBe(stokSebelum);

    // Order asal sudah ter-GR penuh, jadi claim tidak pernah diangkat ke SAP.
    await outbox.collect();
    const gr = await db
      .select({ id: sapOutbox.id })
      .from(sapOutbox)
      .where(and(eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, terima.id)));
    expect(gr).toHaveLength(0);
  });

  it('sesi tanpa satu pun scan → semua MISSING, receipt tanpa line, outbox SKIPPED', async () => {
    const D = await issue([{ vendorPartId: vpB, boxes: 1 }]);
    const sesi = await receiving.open(picklistCode(D.picklistNo), actor);
    const closed = await receiving.close(sesi.id, 'Truk tidak datang', actor);
    expect(closed).toMatchObject({
      picklistStatus: 'PARTIAL',
      missingCount: 1,
      lines: [{ boxReceived: 0, boxMissing: 1 }],
    });

    await outbox.collect();
    const [row] = await db
      .select({ status: sapOutbox.status })
      .from(sapOutbox)
      .where(and(eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, sesi.id)));
    expect(row?.status).toBe('SKIPPED');
  });

  it('menahan GR yang item PO-nya tidak cocok sebelum menyentuh gateway', async () => {
    const invalid = await issue([{ vendorPartId: vpA, boxes: 1 }]);
    await db.update(picklistLines).set({ sapPoItem: '00999' })
      .where(eq(picklistLines.picklistId, invalid.id));
    const sesi = await receiving.open(picklistCode(invalid.picklistNo), actor);
    await receiving.scan(sesi.id, kanbanCode(invalid.lines[0]!.kanbanIds[0]!), actor);
    await receiving.close(sesi.id, undefined, actor);
    await outbox.collect();

    const [row] = await db.select().from(sapOutbox).where(and(
      eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, sesi.id),
    ));
    expect(row).toMatchObject({ status: 'HELD', attempts: 0 });
    expect(row?.lastError).toContain('item PO tidak sesuai dengan part');
    await writer.flush([row!.id]);
    const [stillHeld] = await db.select().from(sapOutbox).where(eq(sapOutbox.id, row!.id));
    expect(stillHeld).toMatchObject({ status: 'HELD', attempts: 0 });
  });

  it('kegagalan sementara kembali ke antrean dengan waktu retry', async () => {
    const retryable = await issue([{ vendorPartId: vpB, boxes: 1 }]);
    const sesi = await receiving.open(picklistCode(retryable.picklistNo), actor);
    await receiving.scan(sesi.id, kanbanCode(retryable.lines[0]!.kanbanIds[0]!), actor);
    await receiving.close(sesi.id, undefined, actor);
    await outbox.collect();
    const [row] = await db.select().from(sapOutbox).where(and(
      eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, sesi.id),
    ));
    const failingWriter = new SapWriterService(db, {
      mode: 'fake',
      enabled: true,
      send: async () => { throw new Error('staging sedang offline'); },
    });
    await failingWriter.flush([row!.id]);
    const [scheduled] = await db.select().from(sapOutbox).where(eq(sapOutbox.id, row!.id));
    expect(scheduled).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'staging sedang offline' });
    expect(scheduled?.nextAttemptAt).toBeInstanceOf(Date);
  });

  it('receipt CLOSED bisa dibatalkan sebelum GR terkirim dan seluruh mutasi dipulihkan', async () => {
    const E = await issue([{ vendorPartId: vpA, boxes: 1 }]);
    const sesi = await receiving.open(picklistCode(E.picklistNo), actor);
    await receiving.scan(sesi.id, kanbanCode(E.lines[0]!.kanbanIds[0]!), actor);
    await receiving.close(sesi.id, undefined, actor);
    await outbox.collect();

    await expect(receiving.cancel(sesi.id, 'Receipt salah scan', actor)).resolves.toMatchObject({
      id: sesi.id,
      status: 'CANCELLED',
      picklistId: E.id,
    });

    const [receipt] = await db.select({ status: receiptHeaders.status }).from(receiptHeaders)
      .where(eq(receiptHeaders.id, sesi.id));
    const [pl] = await db.select({ status: picklistHeaders.status }).from(picklistHeaders)
      .where(eq(picklistHeaders.id, E.id));
    const [kanban] = await db.select({ status: kanbans.status, receiptId: kanbans.receiptId })
      .from(kanbans).where(eq(kanbans.id, E.lines[0]!.kanbanIds[0]!));
    const [sap] = await db.select({ status: sapOutbox.status }).from(sapOutbox)
      .where(and(eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, sesi.id)));
    expect(receipt?.status).toBe('CANCELLED');
    expect(pl?.status).toBe('SHIPPED');
    expect(kanban).toEqual({ status: 'SHIPPED', receiptId: null });
    expect(sap?.status).toBe('SKIPPED');

    const mutations = await db.select({ delta: stockMutations.deltaPcs, type: stockMutations.type })
      .from(stockMutations).where(eq(stockMutations.partId, partA)).orderBy(desc(stockMutations.id)).limit(2);
    expect(mutations).toContainEqual({ delta: -100, type: 'ADJUST' });
    const audit = await db.select({ action: auditLogs.action }).from(auditLogs)
      .where(and(eq(auditLogs.entity, 'TT_RECEIPT_H'), eq(auditLogs.entityId, String(sesi.id))))
      .orderBy(asc(auditLogs.id));
    expect(audit.map((row) => row.action)).toEqual(['OPEN', 'CLOSE', 'CANCEL']);

    await outbox.collect();
    const stillOne = await db.select({ id: sapOutbox.id }).from(sapOutbox)
      .where(and(eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, sesi.id)));
    expect(stillOne).toHaveLength(1);
  });

  it.each(['PROCESSING', 'STAGED'] as const)('GR %s tidak bisa dibatalkan dan tidak ada data yang berubah', async (status) => {
    const S = await issue([{ vendorPartId: vpB, boxes: 1 }]);
    const sesi = await receiving.open(picklistCode(S.picklistNo), actor);
    await receiving.scan(sesi.id, kanbanCode(S.lines[0]!.kanbanIds[0]!), actor);
    await receiving.close(sesi.id, undefined, actor);
    await outbox.collect();
    const gr = and(eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, sesi.id));
    await db.update(sapOutbox).set({ status }).where(gr);
    const snapshot = async () => ({
      outbox: await db.select({ docType: sapOutbox.docType, status: sapOutbox.status }).from(sapOutbox).where(gr),
      receipt: await db.select({ status: receiptHeaders.status }).from(receiptHeaders).where(eq(receiptHeaders.id, sesi.id)),
      order: await db.select({ status: picklistHeaders.status }).from(picklistHeaders).where(eq(picklistHeaders.id, S.id)),
      kanban: await db.select({ status: kanbans.status }).from(kanbans).where(eq(kanbans.id, S.lines[0]!.kanbanIds[0]!)),
      mutations: (await db.select({ id: stockMutations.id }).from(stockMutations).where(eq(stockMutations.partId, partB))).length,
    });
    const before = await snapshot();
    expect(before).toMatchObject({ outbox: [{ docType: 'GR', status }], receipt: [{ status: 'CLOSED' }], kanban: [{ status: 'RECEIVED' }] });

    await expect(receiving.cancel(sesi.id, 'Salah scan', actor)).rejects.toThrow('tidak bisa dibatalkan');
    expect(await snapshot()).toEqual(before);
  });

  it('GR POSTED dibatalkan menjadi reversal 102, stok dibalik, kanban SHIPPED, lalu Fake SAP mempostingnya', async () => {
    const F = await issue([{ vendorPartId: vpB, boxes: 1 }]);
    const sesi = await receiving.open(picklistCode(F.picklistNo), actor);
    await receiving.scan(sesi.id, kanbanCode(F.lines[0]!.kanbanIds[0]!), actor);
    await receiving.close(sesi.id, undefined, actor);
    await outbox.collect();

    const [pending] = await db.select().from(sapOutbox)
      .where(and(eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, sesi.id)));
    await writer.flush([pending!.id]);
    const [sent] = await db.select().from(sapOutbox).where(eq(sapOutbox.id, pending!.id));
    expect(sent).toMatchObject({ status: 'POSTED', sapDocNumber: `FAKE-${sent!.id}` });

    // Pembalik hanya didukung gateway fake; .env lokal bisa saja memakai mssql.
    const gateway = process.env.SAP_GATEWAY;
    process.env.SAP_GATEWAY = 'fake';
    const cancelled = await receiving.cancel(sesi.id, 'GR salah posting', actor)
      .finally(() => { if (gateway === undefined) delete process.env.SAP_GATEWAY; else process.env.SAP_GATEWAY = gateway; });
    expect(cancelled).toMatchObject({ id: sesi.id, status: 'CANCELLED', picklistId: F.id });
    expect(cancelled.reversalOutboxId).toEqual(expect.any(Number));
    const [reversal] = await db.select().from(sapOutbox).where(
      eq(sapOutbox.id, cancelled.reversalOutboxId!),
    );
    expect(reversal).toMatchObject({
      docType: 'GR_REVERSAL',
      movementType: '102',
      idempotencyKey: `${sesi.receiptNo}:REV`,
      status: 'PENDING',
    });
    expect(reversal!.payload).toMatchObject({
      docType: 'GR_REVERSAL',
      movementType: '102',
      reversalOf: `FAKE-${sent!.id}`,
    });
    const [restoredKanban] = await db.select({
      status: kanbans.status, receiptId: kanbans.receiptId,
    }).from(kanbans).where(eq(kanbans.id, F.lines[0]!.kanbanIds[0]!));
    const [restoredPicklist] = await db.select({ status: picklistHeaders.status })
      .from(picklistHeaders).where(eq(picklistHeaders.id, F.id));
    expect(restoredKanban).toEqual({ status: 'SHIPPED', receiptId: null });
    expect(restoredPicklist?.status).toBe('SHIPPED');
    const reversalMutation = await db.select({
      delta: stockMutations.deltaPcs, type: stockMutations.type,
    }).from(stockMutations).where(and(
      eq(stockMutations.partId, partB), eq(stockMutations.refTable, 'TT_RECEIPT_L'),
    )).orderBy(desc(stockMutations.id)).limit(1);
    expect(reversalMutation[0]).toEqual({ delta: -50, type: 'ADJUST' });

    await writer.flush([reversal!.id]);
    const [reversalSent] = await db.select().from(sapOutbox).where(eq(sapOutbox.id, reversal!.id));
    expect(reversalSent).toMatchObject({
      status: 'POSTED', sapDocNumber: `FAKE-${reversal!.id}`,
    });

    await db.update(sapOutbox).set({ status: 'FAILED', attempts: 8, lastError: 'uji' })
      .where(eq(sapOutbox.id, reversal!.id));
    await expect(outbox.hold([reversal!.id], actor.userId)).resolves.toEqual({ ditahan: 1 });
    const [held] = await db.select().from(sapOutbox).where(eq(sapOutbox.id, reversal!.id));
    expect(held).toMatchObject({ status: 'HELD', attempts: 8 });
    await outbox.releaseHeld();
    const [stillHeld] = await db.select().from(sapOutbox).where(eq(sapOutbox.id, reversal!.id));
    expect(stillHeld?.status).toBe('HELD');
    await expect(outbox.retry([reversal!.id], actor.userId)).resolves.toEqual({ diulang: 1, tetapDitahan: 0 });
    const [retried] = await db.select().from(sapOutbox).where(eq(sapOutbox.id, reversal!.id));
    expect(retried).toMatchObject({ status: 'PENDING', attempts: 0, lastError: null });
    const outboxAudit = await db.select({ action: auditLogs.action }).from(auditLogs)
      .where(and(eq(auditLogs.entity, 'TT_SAP_OUTBOX'), eq(auditLogs.entityId, String(reversal!.id))))
      .orderBy(asc(auditLogs.id));
    expect(outboxAudit.map((row) => row.action)).toEqual(['HOLD', 'RETRY']);
    await writer.flush([reversal!.id]);
    const [resent] = await db.select().from(sapOutbox).where(eq(sapOutbox.id, reversal!.id));
    expect(resent).toMatchObject({ status: 'POSTED', attempts: 1, sapDocNumber: `FAKE-${reversal!.id}` });
  });

  it('sesi receipt tidak dapat dibaca atau dipakai operator pabrik lain', async () => {
    const pl = await issue([{ vendorPartId: vpA, boxes: 1 }]);
    const opened = await receiving.open(picklistCode(pl.picklistNo), actor);
    const plantLain = actor.plantId + 100000;
    await expect(receiving.get(opened.id, plantLain)).rejects.toBeInstanceOf(NotFoundException);
    await expect(receiving.scan(opened.id, kanbanCode(String(pl.lines[0]!.kanbanIds[0])), {
      ...actor, plantId: plantLain,
    })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('barcode bukan Delivery Sheet / DO tidak ada → ditolak sebelum menyentuh DB', async () => {
    await expect(receiving.open('ARES:K:01J8Z3M5X8Q9W2Y7V6T5R4S3P2', actor)).rejects.toThrow(
      /Bukan barcode Delivery Sheet/,
    );
    await expect(receiving.open('ARES:D:PL-000101-9999-0', actor)).rejects.toThrow(
      /tidak ditemukan/,
    );
  });

  it('barcode Order Sheet ditolak; Delivery Sheet order yang belum dikonfirmasi kirim ditolak', async () => {
    const G = await issue([{ vendorPartId: vpA, boxes: 1 }], false);
    await expect(
      receiving.open(formatScanCode({ kind: 'PICKLIST', no: G.picklistNo, revision: 0 }), actor),
    ).rejects.toThrow(/Ini barcode Order Sheet/);
    await expect(receiving.open(picklistCode(G.picklistNo), actor)).rejects.toThrow(
      /belum dikonfirmasi kirim/,
    );
  });
  it('Admin lintas plant menerima barang; receipt, stok dan GR tetap di plant order', async () => {
    const other = (await db.select().from(plants)).find(p => p.id !== actor.plantId)!;
    const wrongPlant = { ...actor, plantId: other.id, role: 'warehouse' };
    const admin = { ...wrongPlant, role: 'admin' };
    const order = await issue([{ vendorPartId: vpA, boxes: 1 }]);
    await expect(receiving.open(picklistCode(order.picklistNo), wrongPlant)).rejects.toBeInstanceOf(NotFoundException);
    const receipt = await receiving.open(picklistCode(order.picklistNo), admin);
    const [header] = await db.select().from(receiptHeaders).where(eq(receiptHeaders.id, receipt.id));
    expect(header!.plantId).toBe(actor.plantId);
    await expect(receiving.scan(receipt.id, kanbanCode(order.lines[0]!.kanbanIds[0]!), wrongPlant)).rejects.toBeInstanceOf(NotFoundException);
    await expect(receiving.scan(receipt.id, kanbanCode(order.lines[0]!.kanbanIds[0]!), admin)).resolves.toMatchObject({ result: 'OK' });
    await expect(receiving.close(receipt.id, undefined, admin)).resolves.toMatchObject({ picklistStatus: 'COMPLETE' });
    const receivedLines = await db.select().from(receiptLines).where(eq(receiptLines.receiptId, receipt.id));
    const mutations = await db.select().from(stockMutations).where(and(eq(stockMutations.refTable, 'TT_RECEIPT_L'), inArray(stockMutations.refId, receivedLines.map(row => row.id))));
    expect(mutations.length).toBeGreaterThan(0);
    expect(mutations.every(row => row.plantId === actor.plantId)).toBe(true);
    await outbox.collect(actor.plantId);
    const [gr] = await db.select().from(sapOutbox).where(and(eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, receipt.id)));
    expect(gr?.plantId).toBe(actor.plantId);
    await expect(receiving.cancel(receipt.id, 'Uji pembatalan Admin lintas plant', { ...admin, plantId: null })).resolves.toMatchObject({ status: 'CANCELLED' });
  });

});

describe('penerimaan qty manual tanpa kanban', () => {
  beforeAll(async () => {
    await db.update(parts).set({ uom: 'KG' }).where(eq(parts.id, partB));
  });
  afterAll(async () => {
    await db.update(parts).set({ uom: 'PC' }).where(eq(parts.id, partB));
  });
  async function manualOrder(boxes = 1000, includeScan = false, ship = true) {
    await db.update(vendorParts).set({ usesKanban: false, qtyPerBox: 1 }).where(eq(vendorParts.id, vpB));
    try {
      return await issue([
        ...(includeScan ? [{ vendorPartId: vpA, boxes: 1 }] : []),
        { vendorPartId: vpB, boxes },
      ], ship);
    } finally {
      await db.update(vendorParts).set({ usesKanban: true, qtyPerBox: 50 }).where(eq(vendorParts.id, vpB));
    }
  }

  async function stockB() {
    const [row] = await db.select({ qty: sql<number>`COALESCE(SUM(${stockMutations.deltaPcs}),0)` })
      .from(stockMutations).where(eq(stockMutations.partId, partB));
    return Number(row?.qty ?? 0);
  }

  it('menyimpan draft, menutup penerimaan campuran, mengirim qty aktual ke outbox, dan membalik stok saat batal', async () => {
    const before = await stockB();
    const order = await manualOrder(1000, true);
    const manual = order.lines[1]!;
    expect(manual.kanbanIds).toEqual([]);
    const session = await receiving.open(picklistCode(order.picklistNo), actor);
    expect(session.lines[1]!.usesKanban).toBe(false);
    expect(session.lines[1]!.uom).toBe('KG');
    await expect(receiving.saveManual(session.id, { picklistLineId: manual.id, qty: 100 }, { ...actor, plantId: -1 }))
      .rejects.toThrow(/tidak ditemukan/);
    await expect(receiving.close(session.id, undefined, actor)).rejects.toThrow(/PPIC/);
    await expect(receiving.saveManual(session.id, { picklistLineId: order.lines[0]!.id, qty: 1 }, actor))
      .rejects.toThrow(/scan kanban/);
    await expect(receiving.saveManual(session.id, { picklistLineId: manual.id, qty: 1001 }, actor))
      .rejects.toThrow(/melebihi/);
    await expect(receiving.saveManual(session.id, { picklistLineId: manual.id, qty: 1.5 }, actor))
      .rejects.toThrow(/bulat/);
    await receiving.saveManual(session.id, { picklistLineId: manual.id, qty: 970 }, actor);
    await receiving.saveManual(session.id, { picklistLineId: manual.id, qty: 950 }, actor);
    expect(await stockB()).toBe(before);
    await outbox.collect(actor.plantId);
    const queuedBefore = await db.select().from(sapOutbox)
      .where(and(eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, session.id)));
    expect(queuedBefore).toEqual([]);
    await receiving.scan(session.id, kanbanCode(order.lines[0]!.kanbanIds[0]!), actor);
    await expect(receiving.close(session.id, undefined, actor)).rejects.toThrow(/Alasan/);
    const closed = await receiving.close(session.id, 'Timbangan aktual kurang 50', actor);
    expect(closed.picklistStatus).toBe('PARTIAL');
    expect(await stockB()).toBe(before + 950);
    expect(closed.recovery).not.toBeNull();
    const recovery = await picklists.get(closed.recovery!.id, null);
    expect(recovery.lines[0]).toMatchObject({ usesKanban: false, pcs: 50, boxOrdered: 50, kanbans: [] });
    const saved = await db.select().from(receiptLines).where(and(
      eq(receiptLines.receiptId, session.id), eq(receiptLines.picklistLineId, manual.id),
    ));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ boxReceived: 0, pcsReceived: 950 });
    await outbox.collect(actor.plantId);
    const [gr] = await db.select().from(sapOutbox).where(and(
      eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, session.id),
    ));
    expect(gr?.status).toBe('PENDING');
    expect((gr?.payload as { items: Array<{ qty: number }> }).items.map((line) => line.qty)).toContain(950);
    await expect(receiving.close(session.id, 'retry', actor)).rejects.toThrow();
    await expect(receiving.saveManual(session.id, { picklistLineId: manual.id, qty: 900 }, actor)).rejects.toThrow();
    expect(await stockB()).toBe(before + 950);
    await receiving.cancel(session.id, 'Uji pembatalan', actor);
    expect(await stockB()).toBe(before);
  });

  it('menutup order seluruhnya manual dan qty nol tidak ikut GR', async () => {
    const order = await manualOrder(100);
    const session = await receiving.open(picklistCode(order.picklistNo), actor);
    await receiving.saveManual(session.id, { picklistLineId: order.lines[0]!.id, qty: 100 }, actor);
    const closed = await receiving.close(session.id, undefined, actor);
    expect(closed.picklistStatus).toBe('COMPLETE');
    const full = await picklists.get(order.id, null);
    expect(full.lines[0]!.status).toBe('RECEIVED');
    await receiving.cancel(session.id, 'Uji pembatalan', actor);
    const restored = await picklists.get(order.id, null);
    expect(restored.lines[0]!.status).toBe('OPEN');

    const empty = await manualOrder(100, true);
    const zeroSession = await receiving.open(picklistCode(empty.picklistNo), actor);
    await receiving.saveManual(zeroSession.id, { picklistLineId: empty.lines[1]!.id, qty: 0 }, actor);
    await receiving.scan(zeroSession.id, kanbanCode(empty.lines[0]!.kanbanIds[0]!), actor);
    await receiving.close(zeroSession.id, 'Ingot belum datang', actor);
    await outbox.collect(actor.plantId);
    const [gr] = await db.select().from(sapOutbox).where(and(
      eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'), eq(sapOutbox.sourceId, zeroSession.id),
    ));
    expect(gr?.status).toBe('PENDING');
    expect((gr?.payload as { items: Array<{ qty: number }> }).items).toHaveLength(1);
  });

  it('membuat recovery berikutnya ketika kirim kurang dan penerimaan juga kurang', async () => {
    const order = await manualOrder(100, false, false);
    await picklists.markDownloaded(order.id, vendorId, actor.plantId);
    const shipment = await picklists.confirmShipment(order.id, {
      lines: [{ picklistLineId: order.lines[0]!.id, boxShipped: 80 }],
    }, { vendorId, userId: actor.userId, plantId: actor.plantId });
    expect(shipment.revision?.revision).toBe(1);
    const session = await receiving.open(picklistCode(order.picklistNo), actor);
    await receiving.saveManual(session.id, { picklistLineId: order.lines[0]!.id, qty: 70 }, actor);
    const receipt = await receiving.close(session.id, 'Aktual kurang 10 kg dari yang dikirim', actor);
    expect(receipt.recovery?.revision).toBe(2);
    const recovery = await picklists.get(receipt.recovery!.id, null);
    expect(recovery.lines[0]).toMatchObject({ pcs: 10, usesKanban: false, kanbans: [] });
  });
});
