import { ConflictException, HttpException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { and, count, desc, eq, inArray, poHeaders, poLines, poItemUsage, settings, vendors, parts, type Database } from '@ares/db';
import { addMonths, normalizeSapPo, poPullTarget, samePoUnit, sapPoMonth, selectedSupplierPo, supplierPoSelectionKey, type SapPoRow } from '@ares/domain';
import { writeAudit } from '../common/audit';
import { InjectDb } from '../db/db.module';
import { QueueService } from '../queue/queue.service';
import { JOBS, QUEUES } from '../queue/queue.constants';
import { readStagingConfig } from './staging.config';
import { SapPoGateway } from './sap-po.gateway';
import type { LivePoOverview, PoSyncResult } from '@ares/contracts';
import { StagingMasterService } from './staging-master.service';

@Injectable()
export class SapPoService {
  constructor(@InjectDb() private readonly db: Database, private readonly gateway: SapPoGateway, private readonly queue: QueueService,
    private readonly stagingMaster?: StagingMasterService) {}

  async liveOverview(month: string, supplierCode?: string): Promise<LivePoOverview> {
    try {
      if (!this.stagingMaster) throw new Error('Staging master unavailable');
      const [raw, supplierRows] = await Promise.all([this.gateway.readPeriod(month), this.stagingMaster.supplierReferences()]);
      const source = supplierRows.filter(s => !supplierCode || s.code === supplierCode);
      const keys = source.map(s => supplierPoSelectionKey(month, s.code));
      const selections = keys.length ? await this.db.select().from(settings).where(inArray(settings.key, keys)) : [];
      const issues: LivePoOverview['issues'] = [];
      const normalized = raw.filter(r => source.some(s => s.code === r.vendorNo?.trim())).flatMap(row => {
        try { return [{ ...normalizeSapPo(row), partName: row.partName?.trim() || row.material?.trim() || '', partNo: row.partNoDash?.trim() || row.material?.trim() || '' }]; }
        catch (error) { issues.push({ poNo: row.poNo.trim(), reason: error instanceof Error ? error.message : 'Item PO tidak valid.' }); return []; }
      });
      const usage = await poItemUsage(this.db, [...new Set(normalized.map(row => row.poNo))]);
      const readAt = new Date().toISOString();
      const items = normalized.map(row => {
        const orderedPcs = usage.get(`${row.poNo}:${row.item}`) ?? 0;
        const openQty = row.inactive ? 0 : row.orderedQty;
        return { vendorId: row.vendorNo, sapPoNo: row.poNo, source: 'SAP' as const, item: row.item,
          material: row.material, validFrom: row.validFrom, validTo: row.validTo,
          partNo: row.partNo, partName: row.partName, uom: row.uom, openQty, isActive: !row.inactive,
          syncedAt: readAt, orderedPcs, remainingPcs: Math.max(0, openQty - orderedPcs) };
      });
      const suppliers = source.map(s => {
        const own = items.filter(row => row.vendorId === s.code);
        const selectedPoNo = selectedSupplierPo(own.filter(row => row.isActive).map(row => row.sapPoNo),
          selections.find(row => row.key === supplierPoSelectionKey(month, s.code))?.value);
        return { id: s.code, name: s.name, sapVendorNo: s.code, poNos: [...new Set(own.map(row => row.sapPoNo))],
          selectedPoNo,
          itemCount: own.length, openQty: own.reduce((n, row) => n + row.openQty, 0),
          orderedPcs: own.reduce((n, row) => n + row.orderedPcs, 0), remainingPcs: own.reduce((n, row) => n + row.remainingPcs, 0),
          syncedAt: own.length ? readAt : null };
      });
      return { suppliers, items, readAt, issues };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('PO staging belum dapat dibaca. Periksa koneksi dan sumber SAP.');
    }
  }

  async selectPo(month: string, supplierCode: string, poNo: string, userId: number) {
    const live = await this.liveOverview(month, supplierCode);
    if (live.issues.length || !live.items.some(row => row.sapPoNo === poNo && row.isActive))
      throw new ConflictException('PO tidak tersedia atau tidak aktif untuk supplier dan bulan ini. Perbarui daftar PO.');
    const key = supplierPoSelectionKey(month, supplierCode);
    await this.db.transaction(async tx => {
      // Upsert mengunci kunci unik agar dua perubahan pilihan tersimpan berurutan.
      await tx.insert(settings).values({ key, value: '' }).onDuplicateKeyUpdate({ set: { key } });
      const [previous] = await tx.select().from(settings).where(eq(settings.key, key)).for('update');
      await tx.update(settings).set({ value: poNo }).where(eq(settings.key, key));
      await writeAudit(tx, 'TM_SETTING', key, 'UPDATE', userId, { value: previous?.value || null }, { value: poNo });
    });
    return { selectedPoNo: poNo };
  }

  async refreshForOrder(vendorId: number, deliveryDate: string) {
    const [vendor] = await this.db.select({ code: vendors.sapVendorNo }).from(vendors).where(eq(vendors.id, vendorId));
    if (!vendor?.code) throw new ConflictException('Supplier belum memiliki kode SAP.');
    try {
      const result = await this.sync(deliveryDate.slice(0, 7), false, { supplierCode: vendor.code, forOrder: true });
      if (result.failed) throw new ConflictException(result.issues[0]?.reason ?? 'PO staging belum valid untuk order ini.');
      return result;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('PO staging belum dapat diperiksa. Order belum diterbitkan; coba kembali setelah koneksi tersedia.');
    }
  }

  async enqueue(month: string, preview: boolean, userId: number) {
    if (!preview && !readStagingConfig().STAGING_PULL_ENABLED) throw new ConflictException('Penarikan PO belum diaktifkan');
    const jobId = await this.queue.add(QUEUES.SAP, JOBS.SAP_SYNC_PO, { month, preview, userId });
    return { queued: true, jobId };
  }

  async job(id: string) {
    const job = await this.queue.get(QUEUES.SAP).getJob(id);
    if (!job || job.name !== JOBS.SAP_SYNC_PO) throw new NotFoundException('Proses tarik PO tidak ditemukan');
    return { state: await job.getState(), result: job.returnvalue as PoSyncResult | null, error: job.failedReason || null };
  }

  /** F-44: tanggal tarik PO bulanan, diubah Admin/PPIC; baris awal dari migrasi 0025. */
  async pullDay(): Promise<number> {
    const [row] = await this.db.select({ value: settings.value }).from(settings)
      .where(eq(settings.key, 'PO_PULL_DAY')).limit(1);
    return Number(row?.value ?? 24);
  }

  async setPullDay(day: number, userId: number) {
    await this.db.transaction(async (tx) => {
      const [row] = await tx.select().from(settings).where(eq(settings.key, 'PO_PULL_DAY')).for('update');
      if (row) await tx.update(settings).set({ value: String(day) }).where(eq(settings.id, row.id));
      else await tx.insert(settings).values({ key: 'PO_PULL_DAY', value: String(day) });
      await writeAudit(tx, 'TM_SETTING', 'PO_PULL_DAY', 'UPDATE', userId, { value: row?.value ?? null }, { value: String(day) });
    });
    return { pullDay: day };
  }

  /** Job harian worker: tarik hanya pada tanggal tarik, untuk PO bulan berikutnya. */
  async runScheduled(now = new Date()) {
    if (!readStagingConfig().STAGING_PULL_ENABLED) return { skipped: 'Penarikan PO nonaktif' };
    const target = poPullTarget(now, await this.pullDay());
    return target ? this.sync(target) : { skipped: 'Bukan tanggal tarik PO' };
  }

  async status(month = sapPoMonth()) {
    const [rows] = await this.db.select({ count: count() }).from(poHeaders)
      .where(and(eq(poHeaders.source, 'SAP'), eq(poHeaders.validFrom, `${month}-01`)));
    const [last] = await this.db.select({ at: poLines.syncedAt }).from(poLines)
      .innerJoin(poHeaders, eq(poHeaders.id, poLines.poId))
      .where(and(eq(poHeaders.source, 'SAP'), eq(poHeaders.validFrom, `${month}-01`)))
      .orderBy(desc(poLines.syncedAt)).limit(1);
    return {
      enabled: readStagingConfig().STAGING_PULL_ENABLED, month, count: Number(rows?.count ?? 0),
      syncedAt: last?.at ?? null, pullDay: await this.pullDay(),
    };
  }

  /**
   * Tarik PO untuk bulan order `month`, berdasarkan cutoff CHR_CREATE_DATE2 tanggal 24.
   * Seluruh item satu PO diterapkan atomik, PO lain tetap bisa diproses.
   */
  async sync(month = addMonths(sapPoMonth(), 1), preview = false, target: { supplierCode?: string; forOrder?: boolean } = {}): Promise<PoSyncResult> {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Bulan PO tidak valid');
    if (!preview && !target.forOrder && !readStagingConfig().STAGING_PULL_ENABLED) throw new ConflictException('Penarikan PO dinonaktifkan');
    const raw = (await this.gateway.readPeriod(month)).filter(row => !target.supplierCode || row.vendorNo?.trim() === target.supplierCode);
    const result: PoSyncResult = { month, preview, fetched: raw.length, imported: 0, failed: 0, issues: [], rows: [] };
    const groups = new Map<string, SapPoRow[]>();
    for (const row of raw) groups.set(row.poNo.trim(), [...(groups.get(row.poNo.trim()) ?? []), row]);
    const supplierCodes = [...new Set(raw.map((row) => row.vendorNo?.trim()).filter((x): x is string => Boolean(x)))];
    const materials = [...new Set(raw.map((row) => row.material?.trim()).filter((x): x is string => Boolean(x)))];
    const [supplierRows, partRows] = await Promise.all([
      supplierCodes.length ? this.db.select().from(vendors).where(inArray(vendors.sapVendorNo, supplierCodes)) : Promise.resolve([]),
      materials.length ? this.db.select().from(parts).where(inArray(parts.sapMaterialNo, materials)) : Promise.resolve([]),
    ]);
    for (const [poNo, source] of groups) {
      try {
        const normalized = source.map(normalizeSapPo);
        const first = normalized[0]!;
        if (first.validFrom !== `${month}-01` || normalized.some((row) => row.vendorNo !== first.vendorNo || row.validFrom !== first.validFrom))
          throw new Error('Supplier atau periode dalam satu PO tidak konsisten');
        if (new Set(normalized.map((row) => row.item)).size !== normalized.length) throw new Error('Item PO duplikat pada sumber SAP');
        const linked = !preview && this.stagingMaster ? await this.stagingMaster.preparePoReferences(first.vendorNo, [...new Set(normalized.map(row => row.material))]) : null;
        const supplier = linked?.vendor ?? supplierRows.find((row) => row.sapVendorNo === first.vendorNo && row.isActive);
        if (!supplier) throw new Error(`Supplier ${first.vendorNo} belum terdaftar/aktif di ARES`);
        const mapped = normalized.map((row) => {
          const part = (linked?.parts ?? partRows).find((p) => p.sapMaterialNo === row.material && p.isActive);
          if (!part) throw new Error(`Material ${row.material} belum terdaftar/aktif di ARES`);
          if (!samePoUnit(row.uom, part.uom)) throw new Error(`Satuan material ${row.material} berbeda: SAP ${row.uom}, ARES ${part.uom}`);
          return { ...row, partId: part.id };
        });
        await this.db.transaction(async (tx) => {
          const [existing] = await tx.select().from(poHeaders).where(eq(poHeaders.sapPoNo, poNo)).for('update');
          if (existing && (existing.source !== 'SAP' || existing.vendorId !== supplier.id))
            throw new Error('Nomor PO sudah ada dengan sumber atau supplier berbeda; perlu pemeriksaan');
          const stored = existing ? await tx.select().from(poLines).where(eq(poLines.poId, existing.id)).for('update') : [];
          for (const row of mapped) {
            const previous = stored.find((line) => line.item === row.item);
            if (previous && (previous.partId !== row.partId || previous.sapPlantNo !== row.plant || previous.sapUom !== row.uom))
              throw new Error(`Identitas material/plant/satuan item ${row.item} berubah; perlu pemeriksaan`);
          }
          if (preview) return;
          // Periode cache mengikuti tanggal SAP; snapshot PO pada Order Sheet tetap utuh.
          if (existing && (existing.validFrom !== first.validFrom || existing.validTo !== first.validTo))
            await tx.update(poHeaders).set({ validFrom: first.validFrom, validTo: first.validTo }).where(eq(poHeaders.id, existing.id));
          const poId = existing?.id ?? (await tx.insert(poHeaders).values({
            sapPoNo: poNo, source: 'SAP', vendorId: supplier.id, validFrom: first.validFrom, validTo: first.validTo,
          }).$returningId())[0]!.id;
          for (const row of mapped) {
            // Qty PO menjadi batas pesanan ARES; sisanya dihitung dari Order Sheet (F-19).
            const values = { partId: row.partId, orderedQty: row.orderedQty, openQty: row.inactive ? 0 : row.orderedQty,
              balanceVerified: true, isActive: !row.inactive, sapPlantNo: row.plant, sapUom: row.uom, syncedAt: new Date() };
            await tx.insert(poLines).values({ poId, item: row.item, ...values }).onDuplicateKeyUpdate({ set: values });
          }
          // Item yang hilang dari PO pada snapshot lengkap tidak boleh tetap tersedia untuk order.
          for (const line of stored.filter((line) => !mapped.some((row) => row.item === line.item))) {
            await tx.update(poLines).set({ openQty: 0, isActive: false, syncedAt: new Date() }).where(eq(poLines.id, line.id));
          }
        });
        result.imported += mapped.length;
        result.rows.push(...mapped.slice(0, Math.max(0, 100 - result.rows.length)).map(({ poNo, item, vendorNo, material, orderedQty }) => ({ poNo, item, vendorNo, material, orderedQty })));
      } catch (error) {
        result.failed += source.length;
        // Hanya error validasi boleh terlihat; rincian SQL/credential tidak dikirim ke browser.
        const reason = error instanceof Error && !('query' in error) && !('code' in error)
          ? error.message : 'Gagal menyimpan PO, coba lagi';
        if (result.issues.length < 100) result.issues.push({ poNo, reason });
      }
    }
    if (!preview && target.supplierCode && !result.failed) {
      const [vendor] = await this.db.select({ id: vendors.id }).from(vendors).where(eq(vendors.sapVendorNo, target.supplierCode));
      if (vendor) await this.db.transaction(async tx => {
        const headers = await tx.select({ id: poHeaders.id, no: poHeaders.sapPoNo }).from(poHeaders)
          .where(and(eq(poHeaders.vendorId, vendor.id), eq(poHeaders.source, 'SAP'), eq(poHeaders.validFrom, `${month}-01`))).for('update');
        const missing = headers.filter(h => !groups.has(h.no)).map(h => h.id);
        if (missing.length) await tx.update(poLines).set({ isActive: false, openQty: 0, syncedAt: new Date() }).where(inArray(poLines.poId, missing));
      });
    }
    return result;
  }
}
