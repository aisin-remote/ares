import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getDb, closeDb, eq, and, inArray, vendors, parts, vendorParts, vendorCutoffs, users, auditLogs, type Database } from '@ares/db';
import { SapMasterService } from './sap-master.service';
import type { SapMasterGateway } from './sap-master.gateway';
import type { QueueService } from '../queue/queue.service';
import { SapController } from './sap.controller';
import { PERMISSION_KEY } from '../auth/permissions.guard';
import { MasterService } from '../master/master.service';

const db = getDb();
const read = vi.fn();
const queue = { add: vi.fn().mockResolvedValue('test') } as unknown as QueueService;
const stamp = Date.now().toString().slice(-8);
const V = `MV${stamp}`, M1 = `MM1${stamp}`, M2 = `MM2${stamp}`;
const fixtureVendors = [V, `X${stamp}`, `OLD${stamp}`];
// Snapshot palsu tidak boleh mengarsipkan master asli pada database pengujian bersama.
function scopedDatabase(target: any): any {
  return new Proxy(target, {
    get(database, key) {
      if (key === 'transaction') return (callback: (tx: unknown) => unknown) => database.transaction((tx: unknown) => callback(scopedDatabase(tx)));
      if (key === 'select') return (...args: unknown[]) => {
        const builder = database.select(...args);
        const from = builder.from.bind(builder);
        builder.from = (table: unknown) => {
          const query = from(table);
          if (table === vendors) return query.where(inArray(vendors.sapVendorNo, fixtureVendors));
          if (table === parts) return query.where(inArray(parts.sapMaterialNo, [M1, M2]));
          if (table === vendorParts) return query.where(inArray(vendorParts.vendorId,
            db.select({ id: vendors.id }).from(vendors).where(inArray(vendors.sapVendorNo, fixtureVendors))));
          return query;
        };
        return builder;
      };
      return Reflect.get(database, key);
    },
  });
}
const service = new SapMasterService(scopedDatabase(db) as Database, { read } as unknown as SapMasterGateway, queue);
let userId: number;
let legacyId: number;
let legacyCutoffId: number;

const snapshot = (over: { vendorName?: string } = {}) => ({
  vendors: [
    { supplierId: `${V}  `, name: `${over.vendorName ?? 'SUPPLIER UJI MASTER'}  `, address: 'JL UJI ', deleted: ' ' },
    { supplierId: `X${stamp}`, name: 'TIDAK DIPAKAI', address: null, deleted: '' },
  ],
  parts: [
    { material: M1, name: 'PART SATU', uom: 'PC', partNoDash: `${M1}-D`, backNo: 'B1', boxType: 'BX', qtyPerBox: 10, deleted: '' },
    { material: M2, name: 'PART DUA', uom: 'PC', partNoDash: null, backNo: null, boxType: null, qtyPerBox: 0, deleted: '' },
  ],
  vendorParts: [{ supplierId: V, material: M1 }, { supplierId: V, material: M1 }, { supplierId: V, material: M2 }],
  kanbans: [{ material: M1, wcVendor: V, backNo: 'K1', boxType: null, qtyPerBox: 25, rack: 'R9', deleted: '' }],
});

beforeAll(async () => {
  vi.stubEnv('STAGING_PULL_ENABLED', 'true');
  userId = (await db.select({ id: users.id }).from(users).limit(1))[0]!.id;
  legacyId = (await db.insert(vendors).values({ sapVendorNo: `OLD${stamp}`, name: 'Supplier Excel lama', isActive: true }).$returningId())[0]!.id;
  legacyCutoffId = (await db.insert(vendorCutoffs).values({ vendorId: legacyId, arrivalTime: '10:00:00' }).$returningId())[0]!.id;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  const [vendor] = await db.select().from(vendors).where(eq(vendors.sapVendorNo, V));
  const partIds = (await db.select({ id: parts.id }).from(parts).where(inArray(parts.sapMaterialNo, [M1, M2]))).map((p) => p.id);
  const auditIds = [vendor?.id, legacyId, ...partIds,
    ...(await db.select({ id: vendors.id }).from(vendors).where(eq(vendors.sapVendorNo, `X${stamp}`))).map((row) => row.id)];
  if (vendor) auditIds.push(...(await db.select({ id: vendorParts.id }).from(vendorParts).where(eq(vendorParts.vendorId, vendor.id))).map((row) => row.id));
  if (vendor) await db.delete(vendorParts).where(eq(vendorParts.vendorId, vendor.id));
  await db.delete(auditLogs).where(and(inArray(auditLogs.action, ['SYNC_SAP', 'STAGING_MASTER_EXCLUDED', 'UPDATE']), eq(auditLogs.userId, userId),
    inArray(auditLogs.entityId, auditIds.filter((id): id is number => id != null).map(String)),
    inArray(auditLogs.entity, ['TM_VENDOR', 'TM_PARTS', 'TM_VENDOR_PARTS', 'vendors'])));
  await db.delete(vendors).where(inArray(vendors.sapVendorNo, [V, `X${stamp}`, `OLD${stamp}`]));
  if (partIds.length) await db.delete(parts).where(inArray(parts.id, partIds));
  await closeDb();
});

describe('tarik master SAP ke ARES (F-01, F-02)', () => {
  it('pratinjau tidak menulis dan membaca semua supplier dari staging', async () => {
    read.mockResolvedValue(snapshot());
    const result = await service.sync(true, userId);
    expect(result).toMatchObject({
      preview: true,
      vendors: { created: 2, updated: 0 },
      parts: { created: 2 },
      vendorParts: { created: 1, skipped: 1 },
    });
    expect(await db.select().from(vendors).where(eq(vendors.sapVendorNo, V))).toHaveLength(0);
  });

  it('sinkron membuat master; qty dari part dan rak dari kanban supplier; tanpa qty per box dilewati dengan alasan', async () => {
    read.mockResolvedValue(snapshot());
    const result = await service.sync(false, userId);
    expect(result.vendorParts).toEqual({ created: 1, existing: 0, skipped: 1 });
    expect(result.issues.some((i) => i.key.includes(M2) && /Qty per kanban/.test(i.reason))).toBe(true);
    const [vendor] = await db.select().from(vendors).where(eq(vendors.sapVendorNo, V));
    expect(vendor).toMatchObject({ name: 'SUPPLIER UJI MASTER', address: 'JL UJI', isActive: true, plantId: null });
    const [part] = await db.select().from(parts).where(eq(parts.sapMaterialNo, M1));
    expect(part).toMatchObject({ partNo: `${M1}-D`, name: 'PART SATU' });
    const [vp] = await db.select().from(vendorParts).where(eq(vendorParts.vendorId, vendor!.id));
    expect(vp).toMatchObject({ qtyPerBox: 10, backNo: 'K1', rack: 'R9', partId: part!.id });
  });

  it('sinkron ulang: identitas dan kemasan mengikuti staging, ID lama dipertahankan', async () => {
    const [vendor] = await db.select().from(vendors).where(eq(vendors.sapVendorNo, V));
    await db.update(vendorParts).set({ qtyPerBox: 99, backNo: 'PPIC' }).where(eq(vendorParts.vendorId, vendor!.id));
    read.mockResolvedValue(snapshot({ vendorName: 'NAMA BARU' }));
    const result = await service.sync(false, userId);
    expect(result).toMatchObject({ vendors: { created: 0, updated: 1 }, parts: { created: 0, unchanged: 2 }, vendorParts: { existing: 1 } });
    const [after] = await db.select().from(vendors).where(eq(vendors.id, vendor!.id));
    expect(after!.name).toBe('NAMA BARU');
    const [vp] = await db.select().from(vendorParts).where(eq(vendorParts.vendorId, vendor!.id));
    expect(vp).toMatchObject({ qtyPerBox: 10, backNo: 'K1', source: 'SAP' });
  });

  it('pull false memblokir sinkron tapi pratinjau tetap boleh; permission khusus', async () => {
    vi.stubEnv('STAGING_PULL_ENABLED', 'false');
    await expect(service.sync(false, userId)).rejects.toThrow('dinonaktifkan');
    await expect(service.sync(true, userId)).resolves.toMatchObject({ preview: true });
    expect(Reflect.getMetadata(PERMISSION_KEY, SapController.prototype.syncMaster)).toBe('sap.master.sync');
    vi.stubEnv('STAGING_PULL_ENABLED', 'true');
  });

  it('master Excel/dummy tidak muncul atau bisa diaktifkan kembali; konfigurasi supplier SAP tetap dapat diubah', async () => {
    const master = new MasterService(db);
    const actor = { userId, role: 'admin' };
    const [legacy] = await db.select().from(vendors).where(eq(vendors.id, legacyId));
    expect(legacy).toMatchObject({ source: 'LOCAL', isActive: false });
    expect((await master.list('vendors', { page: 1, perPage: 20, q: `OLD${stamp}` }, actor)).meta.total).toBe(0);
    expect((await master.options('vendors', actor)).some((row) => row.value === legacyId)).toBe(false);
    expect((await master.list('vendorCutoffs', { page: 1, perPage: 200 }, actor)).data.some((row) => row.id === legacyCutoffId)).toBe(false);
    expect((await db.select().from(vendorCutoffs).where(eq(vendorCutoffs.id, legacyCutoffId)))[0]?.vendorId).toBe(legacyId);
    await expect(master.setActive('vendors', legacyId, true, actor)).rejects.toThrow('belum terverifikasi');
    const [vendor] = await db.select().from(vendors).where(eq(vendors.sapVendorNo, V));
    await expect(master.update('vendors', vendor!.id, { name: 'Diubah manual' }, actor)).rejects.toThrow('mengikuti staging');
    expect(await master.update('vendors', vendor!.id, { email: 'ppic@example.test' }, actor)).toMatchObject({ email: 'ppic@example.test' });
  });

  it('master yang hilang dari snapshot disembunyikan, lalu sinkron ulang memulihkan ID yang sama', async () => {
    const [before] = await db.select().from(vendors).where(eq(vendors.sapVendorNo, V));
    const raw = snapshot();
    read.mockResolvedValue({ vendors: raw.vendors.slice(1), parts: [], vendorParts: [], kanbans: [] });
    await service.sync(false, userId);
    expect((await db.select().from(vendors).where(eq(vendors.id, before!.id)))[0]).toMatchObject({ source: 'LOCAL', isActive: false });
    read.mockResolvedValue(snapshot());
    await service.sync(false, userId);
    expect((await db.select().from(vendors).where(eq(vendors.sapVendorNo, V)))[0]).toMatchObject({ id: before!.id, source: 'SAP', isActive: true });
  });
});
