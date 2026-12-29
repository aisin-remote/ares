import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BadRequestException, ConflictException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { and, auditLogs, closeDb, eq, getDb, inArray, or, orderStandards, parts, users, vendorCutoffs, vendorParts, vendors } from '@ares/db';
import { stagingMasterDef, type StagingMasterEntity } from '@ares/contracts';
import { StagingMasterService } from './staging-master.service';
import type { StagingDbService } from './staging-db.service';
import { SapController } from './sap.controller';
import { PERMISSION_KEY } from '../auth/permissions.guard';

const db = getDb();
const stamp = Date.now().toString().slice(-7), code = `LV${stamp}`, material = `LM${stamp}`, fresh = `LN${stamp}`;
const source: Record<StagingMasterEntity, Array<Record<string, unknown>>> = {
  vendors: [{ id: code, supplierId: code, name: 'Nama supplier SAP ', address: 'Alamat SAP ', deleted: '0' }],
  parts: [{ id: material, material, name: 'Nama part SAP ', uom: 'PC', partNoDash: `${material}-D`, backNo: 'SAP1', boxType: 'BX', qtyPerBox: 100, deleted: '' }],
  vendorParts: [{ id: `${code}|${material}`, supplierId: code, material, vendorName: 'Nama supplier SAP', partName: 'Nama part SAP', partNoDash: `${material}-D`, uom: 'PC', backNo: 'SAP1', boxType: 'BX', qtyPerBox: 100, rack: 'R1', vendorDeleted: '', partDeleted: '0' }],
};
let unavailable = false;
const queries: Array<{ sql: string; params: Record<string, unknown> }> = [];
const staging = { connect: async () => {
  if (unavailable) throw new Error('offline');
  return { request: () => {
    const params: Record<string, unknown> = {};
    return {
      input(key: string, _type: unknown, value: unknown) { params[key] = value; return this; },
      async query(sql: string) {
        queries.push({ sql, params: { ...params } });
        const entity: StagingMasterEntity = sql.includes('FROM dbo.TM_VENDOR_PARTS VP') ? 'vendorParts'
          : sql.includes('FROM dbo.TM_PARTS WHERE') ? 'parts' : 'vendors';
        const search = params.search ? String(params.search).slice(1, -1).replace(/~(.)/g, '$1').toLowerCase() : '';
        const rows = source[entity].filter(row => (!params.key || row.id === params.key)
          && (!search || Object.values(row).some(value => String(value ?? '').toLowerCase().includes(search))));
        if (params.key0) return { recordset: rows.filter(row => Object.values(params).includes(row.id)) };
        if (sql.includes('COUNT_BIG(*)')) return { recordset: [{ total: rows.length }] };
        return { recordset: structuredClone(rows.slice(Number(params.offset), Number(params.offset) + Number(params.limit))) };
      },
    };
  } };
} } as unknown as StagingDbService;
const service = new StagingMasterService(staging, db);
let userId: number, vendorId: number, partId: number, pairId: number;

beforeAll(async () => {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error('Fixture hanya untuk database lokal.');
  userId = (await db.select({ id: users.id }).from(users).limit(1))[0]!.id;
  vendorId = (await db.insert(vendors).values({ sapVendorNo: code, name: 'Nama lama ARES', email: 'lama@example.test', source: 'LOCAL', isActive: false }).$returningId())[0]!.id;
  partId = (await db.insert(parts).values({ sapMaterialNo: material, partNo: `${material}-OLD`, name: 'Part lama ARES', source: 'LOCAL', isActive: false }).$returningId())[0]!.id;
  pairId = (await db.insert(vendorParts).values({ vendorId, partId, qtyPerBox: 999, backNo: 'OLD', source: 'LOCAL', isActive: false }).$returningId())[0]!.id;
});

afterAll(async () => {
  const vendorIds = (await db.select({ id: vendors.id }).from(vendors).where(inArray(vendors.sapVendorNo, [code, fresh]))).map(v => v.id);
  const pairIds = vendorIds.length ? (await db.select({ id: vendorParts.id }).from(vendorParts).where(inArray(vendorParts.vendorId, vendorIds))).map(v => v.id) : [];
  const cutoffIds = vendorIds.length ? (await db.select({ id: vendorCutoffs.id }).from(vendorCutoffs).where(inArray(vendorCutoffs.vendorId, vendorIds))).map(v => v.id) : [];
  const standardIds = pairIds.length ? (await db.select({ id: orderStandards.id }).from(orderStandards).where(inArray(orderStandards.vendorPartId, pairIds))).map(v => v.id) : [];
  if (vendorIds.length) {
    await db.delete(auditLogs).where(and(eq(auditLogs.userId, userId), or(
      and(eq(auditLogs.entity, 'vendors'), inArray(auditLogs.entityId, vendorIds.map(String))),
      ...(pairIds.length ? [and(eq(auditLogs.entity, 'vendorParts'), inArray(auditLogs.entityId, pairIds.map(String)))] : []),
      ...(cutoffIds.length ? [and(eq(auditLogs.entity, 'vendorCutoffs'), inArray(auditLogs.entityId, cutoffIds.map(String)))] : []),
      ...(standardIds.length ? [and(eq(auditLogs.entity, 'orderStandards'), inArray(auditLogs.entityId, standardIds.map(String)))] : []),
    )));
    await db.delete(vendorCutoffs).where(inArray(vendorCutoffs.vendorId, vendorIds));
    await db.delete(vendorParts).where(inArray(vendorParts.vendorId, vendorIds));
    await db.delete(vendors).where(inArray(vendors.id, vendorIds));
  }
  if (partId) await db.delete(parts).where(eq(parts.id, partId));
  await closeDb();
});

describe('master dibaca langsung dari staging', () => {
  it('order memakai 20 PC dari staging meski lokal 999, tanpa fallback bila sumber hilang', async () => {
    const row = source.vendorParts[0]!;
    try {
      source.vendorParts = [{ ...row, qtyPerBox: 20 }];
      const sizes = await service.orderPackaging(db, [pairId]);
      expect(sizes[pairId]).toEqual({ qtyPerBox: 20, backNo: 'SAP1' });
      expect(200 / sizes[pairId]!.qtyPerBox).toBe(10);
      source.vendorParts = [];
      expect((await service.orderPackaging(db, [pairId]))[pairId]?.qtyPerBox).toBe(0);
      unavailable = true;
      await expect(service.orderPackaging(db, [pairId])).rejects.toThrow('offline');
    } finally {
      unavailable = false;
      source.vendorParts = [row];
      queries.length = 0;
    }
  });

  it('menampilkan sumber staging dan pengaturan ARES tanpa sinkronisasi atau penulisan saat GET', async () => {
    const beforeVendor = await db.select().from(vendors).where(eq(vendors.id, vendorId));
    const beforePair = await db.select().from(vendorParts).where(eq(vendorParts.id, pairId));
    expect(await service.list('vendors')).toMatchObject({ data: [{ id: code, name: 'Nama supplier SAP', email: 'lama@example.test', isActive: true }], meta: { total: 1 } });
    expect(await service.list('parts')).toMatchObject({ data: [{ id: material, partNo: `${material}-D`, name: 'Nama part SAP' }], meta: { total: 1 } });
    expect(await service.list('vendorParts')).toMatchObject({ data: [{ id: `${code}|${material}`, vendorId: code, partId: material, qtyPerBox: 100, backNo: 'SAP1', isActive: true }], meta: { total: 1 } });
    expect(await db.select().from(vendors).where(eq(vendors.id, vendorId))).toEqual(beforeVendor);
    expect(await db.select().from(vendorParts).where(eq(vendorParts.id, pairId))).toEqual(beforePair);
    expect(queries.every(q => !/\b(INSERT|UPDATE|DELETE)\b/.test(q.sql))).toBe(true);
  });

  it('data baru di staging langsung tampil, dan hilangnya sumber tidak digantikan data lama ARES', async () => {
    source.vendors.push({ id: fresh, supplierId: fresh, name: 'Supplier baru staging', address: null, deleted: '' });
    expect(await service.list('vendors', fresh)).toMatchObject({ data: [{ id: fresh, plantId: null }], meta: { total: 1 } });
    expect(await db.select().from(vendors).where(eq(vendors.sapVendorNo, fresh))).toHaveLength(0);
    const saved = source.vendors.shift()!;
    try {
      expect(await service.list('vendors', code)).toMatchObject({ data: [], meta: { total: 0 } });
      await expect(service.update('vendors', code, { email: 'baru@example.test' }, { userId, role: 'admin' })).rejects.toBeInstanceOf(NotFoundException);
    } finally { source.vendors.unshift(saved); }
  });

  it('pagination di SQL, pencarian literal, dan koneksi gagal menghasilkan error tanpa fallback lokal', async () => {
    expect(await service.list('vendors', '', 2, 1)).toMatchObject({ data: [{ id: fresh }], meta: { page: 2, total: 2, totalPages: 2 } });
    expect(queries.at(-1)?.params).toMatchObject({ offset: 1, limit: 1 });
    expect(queries.at(-1)?.sql).toContain('OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY');
    expect((await service.list('vendors', '%_[~')).meta.total).toBe(0);
    expect(queries.at(-1)?.params.search).toBe('%~%~_~[~~%');
    unavailable = true;
    try { await expect(service.list('vendors')).rejects.toBeInstanceOf(ServiceUnavailableException); }
    finally { unavailable = false; }
  });

  it('pilihan supplier dan standar mencakup sumber baru tanpa membuat salinan lokal saat dibaca', async () => {
    expect(await service.supplierReferences()).toEqual(expect.arrayContaining([
      expect.objectContaining({ value: `SAP:${fresh}`, code: fresh, key: undefined }),
      expect.objectContaining({ value: `SAP:${code}`, key: String(vendorId) }),
    ]));
    expect(await service.standardOptions()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: code, parts: [expect.objectContaining({ id: `${code}|${material}`, qtyPerKanban: 100, standardKanban: null })] }),
    ]));
    expect(await db.select().from(vendors).where(eq(vendors.sapVendorNo, fresh))).toHaveLength(0);
  });

  it('menyimpan cutoff dari supplier staging dan edit kebijakan tidak mengosongkan jadwal', async () => {
    const actor = { userId, role: 'admin' };
    await service.saveCutoff(null, { vendorId: `SAP:${code}`, workdays: '1,3,5', leadDays: 2,
      arrivalTime: '13:30', holidayShift: 'BEFORE', rounding: 'FLOOR', downloadWarningHours: 2, confirmWarningHours: 3, isActive: true }, actor);
    const [before] = await db.select().from(vendorCutoffs).where(eq(vendorCutoffs.vendorId, vendorId));
    expect(before).toMatchObject({ workdays: '1,3,5', leadDays: 2, arrivalTime: '13:30:00' });
    expect(await service.listCutoffs(code)).toMatchObject({ data: [{ id: String(before!.id), vendorId: `SAP:${code}` }], meta: { total: 1 } });
    await service.saveCutoff(before!.id, { rounding: 'CEIL', isActive: true }, actor);
    expect((await db.select().from(vendorCutoffs).where(eq(vendorCutoffs.id, before!.id)))[0]).toMatchObject({
      workdays: before!.workdays, leadDays: before!.leadDays, arrivalTime: before!.arrivalTime, rounding: 'CEIL',
    });
    await expect(service.saveCutoff(null, { vendorId: 'SAP:UNKNOWN' }, actor)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('standar tersimpan, dapat diubah dan dinonaktifkan; part asing dan nilai invalid ditolak', async () => {
    const actor = { userId, role: 'admin' };
    const save = (qty: number | null) => service.saveStandards({ vendorId: code, lines: [{ vendorPartId: `${code}|${material}`, standardKanban: qty }] }, actor);
    await save(8);
    expect(await service.standardOptions()).toEqual(expect.arrayContaining([expect.objectContaining({ id: code,
      parts: [expect.objectContaining({ standardKanban: 8 })] })]));
    await save(12);
    expect(await service.listStandards(code)).toMatchObject({ data: [{ vendorPartId: pairId, standardKanban: 12 }], meta: { total: 1 } });
    expect((await db.select().from(orderStandards).where(eq(orderStandards.vendorPartId, pairId)))[0]).toMatchObject({ standardKanban: 12, isActive: true });
    const qty = source.vendorParts[0]!.qtyPerBox;
    source.vendorParts[0]!.qtyPerBox = null;
    await db.update(vendorParts).set({ isActive: false }).where(eq(vendorParts.id, pairId));
    try { await save(null); } finally {
      source.vendorParts[0]!.qtyPerBox = qty;
      await db.update(vendorParts).set({ isActive: true }).where(eq(vendorParts.id, pairId));
    }
    expect((await db.select().from(orderStandards).where(eq(orderStandards.vendorPartId, pairId)))[0]?.isActive).toBe(false);
    const removed = source.vendorParts.shift()!;
    try { expect(await service.listStandards(code)).toMatchObject({ data: [], meta: { total: 0 } }); }
    finally { source.vendorParts.unshift(removed); }
    await expect(save(-1)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.saveStandards({ vendorId: code, lines: [{ vendorPartId: `OTHER|${material}`, standardKanban: 5 }] }, actor)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.saveStandards({ vendorId: code, lines: [1, 2].map(() => ({ vendorPartId: `${code}|${material}`, standardKanban: 5 })) }, actor)).rejects.toBeInstanceOf(BadRequestException);
    const unconfigured = { ...source.vendorParts[0]!, id: `${code}|${fresh}`, material: fresh, partNoDash: `${fresh}-D`, qtyPerBox: null, backNo: null };
    source.vendorParts.push(unconfigured);
    try {
      await expect(service.saveStandards({ vendorId: code, lines: [
        { vendorPartId: `${code}|${material}`, standardKanban: 99 },
        { vendorPartId: unconfigured.id, standardKanban: 5 },
      ] }, actor)).rejects.toBeInstanceOf(BadRequestException);
      expect((await db.select().from(orderStandards).where(eq(orderStandards.vendorPartId, pairId)))[0]).toMatchObject({ standardKanban: 12, isActive: false });
      expect(await service.saveStandards({ vendorId: code, lines: [{ vendorPartId: unconfigured.id, standardKanban: null }] }, actor)).toMatchObject({ saved: 0, unchanged: 1 });
      expect(await db.select().from(parts).where(eq(parts.sapMaterialNo, fresh))).toHaveLength(0);
    } finally { source.vendorParts.pop(); }
  });

  it('pengaturan disimpan ke ARES berdasarkan kode staging dengan ID dan relasi lama tetap sama', async () => {
    await service.update('vendors', code, { email: 'baru@example.test' }, { userId, role: 'admin' });
    expect((await db.select().from(vendors).where(eq(vendors.id, vendorId)))[0]).toMatchObject({ sapVendorNo: code, name: 'Nama supplier SAP', source: 'SAP', email: 'baru@example.test' });
    await service.update('vendors', fresh, { email: 'fresh@example.test' }, { userId, role: 'admin' });
    expect(await service.list('vendors', fresh)).toMatchObject({ data: [{ email: 'fresh@example.test' }] });
    await service.update('vendorParts', `${code}|${material}`, { usesKanban: false }, { userId, role: 'admin' });
    expect((await db.select().from(vendorParts).where(eq(vendorParts.id, pairId)))[0]).toMatchObject({ vendorId, partId, usesKanban: false, qtyPerBox: 1, backNo: 'SAP1' });
    expect((await db.select().from(parts).where(eq(parts.id, partId)))[0]).toMatchObject({ partNo: `${material}-D`, name: 'Nama part SAP', source: 'SAP' });
    expect(await service.list('vendorParts')).toMatchObject({ data: [{ usesKanban: false, qtyPerBox: 1 }] });
    await service.update('vendorParts', `${code}|${material}`, { usesKanban: true }, { userId, role: 'admin' });
    expect((await db.select().from(vendorParts).where(eq(vendorParts.id, pairId)))[0]).toMatchObject({ usesKanban: true, qtyPerBox: 100 });
  });

  it('identitas dan status sumber tidak dapat diubah lewat pengaturan ARES', async () => {
    for (const body of [{ name: 'Nama palsu' }, { isActive: true }, { sapVendorNo: 'OTHER' }, { email: 'bukan email' }]) {
      await expect(service.update('vendors', code, body, { userId, role: 'admin' })).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(service.update('vendorParts', `${code}|${material}`, { qtyPerBox: 20 }, { userId, role: 'admin' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.update('vendorParts', `${code}|${material}`, { poItemDefaultId: null }, { userId, role: 'admin' })).rejects.toBeInstanceOf(BadRequestException);
    expect(stagingMasterDef('vendorParts').fields.filter(f => !f.readOnly).map(f => f.name)).toEqual(['usesKanban']);
    expect(Reflect.getMetadata(PERMISSION_KEY, SapController.prototype.liveMaster)).toBe('master.read');
    expect(Reflect.getMetadata(PERMISSION_KEY, SapController.prototype.updateLiveMaster)).toBe('master.write');
  });

  it('outbound tetap bisa ditautkan saat kemasan kosong; qty nol tidak ditebak menjadi isi kanban', async () => {
    const row = source.vendorParts[0]!;
    const before = { qtyPerBox: row.qtyPerBox, backNo: row.backNo };
    row.qtyPerBox = null; row.backNo = null;
    try {
      expect(await service.prepareOutboundReferences(code, material)).toBe(pairId);
      expect((await db.select().from(vendorParts).where(eq(vendorParts.id, pairId)))[0]).toMatchObject({ usesKanban: true, qtyPerBox: 0, backNo: '' });
    } finally {
      Object.assign(row, before);
      await service.prepareOutboundReferences(code, material);
    }
  });

  it('benturan nomor part tidak mengganti identitas material lain dan seluruh perubahan dibatalkan', async () => {
    const collision = `COL${stamp}`;
    const otherId = (await db.insert(parts).values({ sapMaterialNo: collision, partNo: collision, name: 'Part lain' }).$returningId())[0]!.id;
    const originalDash = source.parts[0]!.partNoDash;
    const before = await db.select().from(vendorParts).where(eq(vendorParts.id, pairId));
    source.parts[0]!.partNoDash = collision;
    try {
      await expect(service.update('vendorParts', `${code}|${material}`, { usesKanban: false }, { userId, role: 'admin' })).rejects.toBeInstanceOf(ConflictException);
      expect(await db.select().from(vendorParts).where(eq(vendorParts.id, pairId))).toEqual(before);
      expect((await db.select().from(parts).where(eq(parts.id, otherId)))[0]?.sapMaterialNo).toBe(collision);
    } finally {
      source.parts[0]!.partNoDash = originalDash;
      await db.delete(parts).where(eq(parts.id, otherId));
    }
  });
});
