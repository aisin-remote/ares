import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { parts, vendorParts, vendors, eq, type Database } from '@ares/db';
import { normalizeSapPart, normalizeSapVendor, pickSapPackaging } from '@ares/domain';
import type { MasterSyncResult } from '@ares/contracts';
import { InjectDb } from '../db/db.module';
import { QueueService } from '../queue/queue.service';
import { JOBS, QUEUES } from '../queue/queue.constants';
import { writeAudit } from '../common/audit';
import { readStagingConfig } from './staging.config';
import { SapMasterGateway } from './sap-master.gateway';

const reason = (error: unknown) =>
  error instanceof Error && !('query' in error) && !('code' in error) ? error.message : 'Gagal menyimpan; periksa log database';

/**
 * Tarik master supplier, part, dan part supplier dari A_DB_STG (F-01, F-02).
 *
 * Identitas master mengikuti snapshot staging. Master lama yang tidak ada
 * pada sumber dinonaktifkan, sementara ID dan relasi historinya dipertahankan.
 * Pabrik, jadwal, email, dan mode penerimaan tetap konfigurasi ARES.
 */
@Injectable()
export class SapMasterService {
  constructor(@InjectDb() private readonly db: Database, private readonly gateway: SapMasterGateway, private readonly queue: QueueService) {}

  async enqueue(preview: boolean, userId: number) {
    if (!preview && !readStagingConfig().STAGING_PULL_ENABLED) throw new ConflictException('Penarikan data SAP belum diaktifkan');
    const jobId = await this.queue.add(QUEUES.SAP, JOBS.SAP_SYNC_MASTER, { preview, userId });
    return { queued: true, jobId };
  }

  async job(id: string) {
    const job = await this.queue.get(QUEUES.SAP).getJob(id);
    if (!job || job.name !== JOBS.SAP_SYNC_MASTER) throw new NotFoundException('Proses tarik master tidak ditemukan');
    return { state: await job.getState(), result: job.returnvalue as MasterSyncResult | null, error: job.failedReason || null };
  }

  async sync(preview: boolean, userId: number): Promise<MasterSyncResult> {
    if (!preview && !readStagingConfig().STAGING_PULL_ENABLED) throw new ConflictException('Penarikan data SAP dinonaktifkan');
    const raw = await this.gateway.read();
    const result: MasterSyncResult = {
      preview,
      vendors: { created: 0, updated: 0, unchanged: 0 },
      parts: { created: 0, updated: 0, unchanged: 0 },
      vendorParts: { created: 0, existing: 0, skipped: 0 },
      issues: [],
    };
    const issue = (key: string, why: string) => { if (result.issues.length < 200) result.issues.push({ key, reason: why }); };

    // Pasangan dobel di staging tidak boleh menabrak unique (PART_ID, VENDOR_ID).
    const pairs = [...new Map(raw.vendorParts
      .map((row) => ({ supplierId: row.supplierId?.trim() ?? '', material: row.material?.trim() ?? '' }))
      .filter((row) => row.supplierId && row.material)
      .map((row) => [`${row.supplierId}|${row.material}`, row] as const)).values()];
    const [localVendors, localParts] = await Promise.all([this.db.select().from(vendors), this.db.select().from(parts)]);
    await this.db.transaction(async (tx) => {
      const verifiedVendors = new Set<number>();
      const verifiedParts = new Set<number>();
      const verifiedPairs = new Set<number>();
      // ── supplier ──
      const vendorId = new Map<string, number | null>();
      for (const row of raw.vendors) {
        try {
          const next = normalizeSapVendor(row);
          const current = localVendors.find((v) => v.sapVendorNo === next.sapVendorNo);
          if (!current) {
            result.vendors.created++;
            if (preview) { vendorId.set(next.sapVendorNo, null); continue; }
            const id = (await tx.insert(vendors).values({ ...next, source: 'SAP' }).$returningId())[0]!.id;
            verifiedVendors.add(id);
            await writeAudit(tx, 'TM_VENDOR', id, 'SYNC_SAP', userId, null, next);
            vendorId.set(next.sapVendorNo, id);
            continue;
          }
          vendorId.set(next.sapVendorNo, current.id);
          verifiedVendors.add(current.id);
          const before = { name: current.name, address: current.address, isActive: current.isActive };
          if (current.source === 'SAP' && before.name === next.name && before.address === next.address && before.isActive === next.isActive) {
            result.vendors.unchanged++; continue;
          }
          result.vendors.updated++;
          if (preview) continue;
          await tx.update(vendors).set({ source: 'SAP', name: next.name, address: next.address, isActive: next.isActive }).where(eq(vendors.id, current.id));
          await writeAudit(tx, 'TM_VENDOR', current.id, 'SYNC_SAP', userId, before, next);
        } catch (error) { issue(`Supplier ${row.supplierId?.trim() || '?'}`, reason(error)); }
      }

      // ── part ──
      const partByMaterial = new Map<string, { id: number | null; row: (typeof raw.parts)[number] }>();
      for (const row of raw.parts) {
        try {
          const next = normalizeSapPart(row);
          const current = localParts.find((p) => p.sapMaterialNo === next.sapMaterialNo);
          const clash = localParts.find((p) => p.partNo === next.partNo && p.sapMaterialNo !== next.sapMaterialNo);
          if (clash) throw new Error(`Nomor part ${next.partNo} sudah dipakai material ${clash.sapMaterialNo}`);
          if (!current) {
            result.parts.created++;
            if (preview) { partByMaterial.set(next.sapMaterialNo, { id: null, row }); continue; }
            const id = (await tx.insert(parts).values({ ...next, source: 'SAP' }).$returningId())[0]!.id;
            verifiedParts.add(id);
            await writeAudit(tx, 'TM_PARTS', id, 'SYNC_SAP', userId, null, next);
            partByMaterial.set(next.sapMaterialNo, { id, row });
            continue;
          }
          partByMaterial.set(next.sapMaterialNo, { id: current.id, row });
          verifiedParts.add(current.id);
          const before = { partNo: current.partNo, name: current.name, uom: current.uom, isActive: current.isActive };
          if (current.source === 'SAP' && before.partNo === next.partNo && before.name === next.name && before.uom === next.uom && before.isActive === next.isActive) {
            result.parts.unchanged++; continue;
          }
          result.parts.updated++;
          if (preview) continue;
          await tx.update(parts).set({ source: 'SAP', partNo: next.partNo, name: next.name, uom: next.uom, isActive: next.isActive }).where(eq(parts.id, current.id));
          await writeAudit(tx, 'TM_PARTS', current.id, 'SYNC_SAP', userId, before, next);
        } catch (error) { issue(`Part ${row.material?.trim() || '?'}`, reason(error)); }
      }

      const localVendorParts = await tx.select().from(vendorParts);
      for (const pair of pairs) {
        const key = `${pair.supplierId} / ${pair.material}`;
        if (!vendorId.has(pair.supplierId)) { issue(key, 'Supplier tidak ada/valid di TM_VENDOR staging'); continue; }
        const part = partByMaterial.get(pair.material);
        if (!part) { issue(key, 'Part tidak ada/valid di TM_PARTS staging'); continue; }
        const vId = vendorId.get(pair.supplierId)!;
        const current = localVendorParts.find((vp) => vp.vendorId === vId && vp.partId === part.id);
        const packaging = pickSapPackaging(pair.supplierId, part.row, raw.kanbans.filter((k) => k.material?.trim() === pair.material))
          ?? (current?.usesKanban === false ? { qtyPerBox: 1, backNo: part.row.backNo?.trim() ?? '', boxType: part.row.boxType?.trim() || null, rack: null } : null);
        if (!packaging) {
          result.vendorParts.skipped++;
          issue(key, 'Qty per kanban atau back number belum lengkap di staging. Lengkapi sumber lalu gunakan Create Kanban.');
          continue;
        }
        if (current) {
          verifiedPairs.add(current.id);
          result.vendorParts.existing++;
          if (!preview) {
            const values = { ...packaging, source: 'SAP' as const,
              qtyPerBox: current.usesKanban ? packaging.qtyPerBox : 1,
              isActive: vendorId.has(pair.supplierId) && normalizeSapPart(part.row).isActive
                && normalizeSapVendor(raw.vendors.find((v) => v.supplierId?.trim() === pair.supplierId)!).isActive };
            await tx.update(vendorParts).set(values).where(eq(vendorParts.id, current.id));
            await writeAudit(tx, 'TM_VENDOR_PARTS', current.id, 'SYNC_SAP', userId, current, values);
          }
          continue;
        }
        result.vendorParts.created++;
        if (preview || vId === null || part.id === null) continue;
        const values = { vendorId: vId, partId: part.id, ...packaging, source: 'SAP' as const,
          isActive: normalizeSapPart(part.row).isActive
            && normalizeSapVendor(raw.vendors.find((v) => v.supplierId?.trim() === pair.supplierId)!).isActive };
        const id = (await tx.insert(vendorParts).values(values).$returningId())[0]!.id;
        verifiedPairs.add(id);
        await writeAudit(tx, 'TM_VENDOR_PARTS', id, 'SYNC_SAP', userId, null, values);
      }
      if (!preview) {
        const exclude = async (table: typeof vendors | typeof parts | typeof vendorParts,
          rows: Array<{ id: number; source: string; isActive: boolean }>, verified: Set<number>, entity: string) => {
          for (const row of rows) {
            if (verified.has(row.id) || (row.source === 'LOCAL' && !row.isActive)) continue;
            await tx.update(table).set({ source: 'LOCAL', isActive: false }).where(eq(table.id, row.id));
            await writeAudit(tx, entity, row.id, 'STAGING_MASTER_EXCLUDED', userId,
              { source: row.source, isActive: row.isActive }, { source: 'LOCAL', isActive: false });
          }
        };
        await exclude(vendorParts, localVendorParts, verifiedPairs, 'TM_VENDOR_PARTS');
        await exclude(vendors, localVendors, verifiedVendors, 'TM_VENDOR');
        await exclude(parts, localParts, verifiedParts, 'TM_PARTS');
      }
    });
    return result;
  }
}
