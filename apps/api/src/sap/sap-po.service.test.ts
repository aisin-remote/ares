import { packagingFixture } from '../sap/packaging.fixture';
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  getDb, closeDb, eq, and, gt, desc, sql, inArray, vendors, parts, plants, users, vendorParts, vendorCutoffs, poHeaders, poLines,
  picklistHeaders, picklistLines, kanbans, kanbanEvents, auditLogs, settings, sapOutbox,
} from '@ares/db';
import type { SapPoRow } from '@ares/domain';
import { SapPoService } from './sap-po.service';
import type { SapPoGateway } from './sap-po.gateway';
import type { QueueService } from '../queue/queue.service';
import { PicklistService } from '../picklist/picklist.service';
import { SequenceService } from '../common/sequence.service';
import { NotifyService } from '../notify/notify.service';
import { SapController } from './sap.controller';
import { PERMISSION_KEY } from '../auth/permissions.guard';
import type { StagingMasterService } from './staging-master.service';
import { ServiceUnavailableException } from '@nestjs/common';

const db = getDb();
const readPeriod = vi.fn();
const queue = { add: vi.fn().mockResolvedValue('test') } as unknown as QueueService;
const service = new SapPoService(db, { readPeriod } as unknown as SapPoGateway, queue);
const stamp = Date.now().toString().slice(-10);
let vendorId: number, partId: number, vpId: number;
let actor: { userId: number; plantId: number };
const source: SapPoRow = {
  poNo: `SP${stamp}`, vendorNo: `SV${stamp}`, createdDate: '20261112', status: '9',
  headerDeleted: '0', closed: '', error: '', item: 10, material: `SM${stamp}`,
  quantity: '10.000', uom: 'PC', plant: '700', lineDeleted: '',
};

beforeAll(async () => {
  vi.stubEnv('STAGING_PULL_ENABLED', 'true');
  const [plant] = await db.select().from(plants).limit(1);
  const [user] = await db.select().from(users).limit(1);
  actor = { plantId: plant!.id, userId: user!.id };
  vendorId = (await db.insert(vendors).values({ sapVendorNo: source.vendorNo!, name: 'Uji tarik PO', plantId: actor.plantId }).$returningId())[0]!.id;
  partId = (await db.insert(parts).values({ sapMaterialNo: source.material!, partNo: source.material!, name: 'Uji part PO' }).$returningId())[0]!.id;
  vpId = (await db.insert(vendorParts).values({ vendorId, partId, qtyPerBox: 1, backNo: 'PO-T' }).$returningId())[0]!.id;
  await db.insert(vendorCutoffs).values({ vendorId, arrivalTime: '14:00:00' });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  if (vendorId) {
    await db.delete(settings).where(eq(settings.key, `PO_SELECTION:2026-11:${source.vendorNo}`));
    await db.delete(auditLogs).where(and(eq(auditLogs.entity, 'TM_SETTING'), eq(auditLogs.entityId, `PO_SELECTION:2026-11:${source.vendorNo}`)));
    const pls = (await db.select({ id: picklistHeaders.id }).from(picklistHeaders).where(eq(picklistHeaders.vendorId, vendorId))).map((p) => p.id);
    if (pls.length) {
      await db.delete(sapOutbox).where(and(eq(sapOutbox.sourceTable, 'TT_PICKLIST_H'), inArray(sapOutbox.sourceId, pls)));
      await db.delete(auditLogs).where(and(eq(auditLogs.entity, 'TT_PICKLIST_H'), inArray(auditLogs.entityId, pls.map(String))));
      const lineIds = (await db.select({ id: picklistLines.id }).from(picklistLines).where(inArray(picklistLines.picklistId, pls))).map((l) => l.id);
      const kIds = lineIds.length ? (await db.select({ id: kanbans.id }).from(kanbans).where(inArray(kanbans.picklistLineId, lineIds))).map((k) => k.id) : [];
      if (kIds.length) {
        await db.delete(kanbanEvents).where(inArray(kanbanEvents.kanbanId, kIds));
        await db.delete(kanbans).where(inArray(kanbans.id, kIds));
      }
      await db.delete(picklistHeaders).where(inArray(picklistHeaders.id, pls));
    }
    await db.delete(poHeaders).where(eq(poHeaders.vendorId, vendorId));
    await db.delete(vendorParts).where(eq(vendorParts.vendorId, vendorId));
    await db.delete(vendors).where(eq(vendors.id, vendorId));
  }
  if (partId) await db.delete(parts).where(eq(parts.id, partId));
  await closeDb();
});

describe('tarik PO SAP ke cache ARES', () => {
  it('pratinjau tidak menulis; sinkron ulang tidak menggandakan; PO sebelum cutoff November berlaku November', async () => {
    readPeriod.mockResolvedValue([source]);
    expect(await service.sync('2026-11', true)).toMatchObject({ imported: 1, failed: 0, preview: true });
    // Rentang bulan berlaku ditentukan gateway dengan cutoff tanggal 24.
    expect(readPeriod).toHaveBeenLastCalledWith('2026-11');
    expect(await db.select().from(poHeaders).where(eq(poHeaders.sapPoNo, source.poNo))).toHaveLength(0);
    expect(await service.sync('2026-11')).toMatchObject({ imported: 1, failed: 0 });
    expect(await service.sync('2026-11')).toMatchObject({ imported: 1, failed: 0 });
    const headers = await db.select().from(poHeaders).where(eq(poHeaders.sapPoNo, source.poNo));
    expect(headers).toHaveLength(1);
    expect(headers[0]).toMatchObject({ source: 'SAP', validFrom: '2026-11-01', validTo: '2026-11-30' });
    const lines = await db.select().from(poLines).where(eq(poLines.poId, headers[0]!.id));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ item: '00010', orderedQty: 10, openQty: 10, balanceVerified: true, sapPlantNo: '700' });
  });
  it('order boleh melebihi sisa PO dan tetap terbit saat sisa nol', async () => {
    const picklist = new PicklistService(db, new SequenceService(), queue, new NotifyService(db, queue), packagingFixture);
    await picklist.issueManual({ vendorId, deliveryDate: '2026-11-22', lines: [{ vendorPartId: vpId, boxes: 4 }] }, actor);
    await expect(picklist.issueManual({ vendorId, deliveryDate: '2026-11-23', lines: [{ vendorPartId: vpId, boxes: 7 }] }, actor))
      .resolves.toMatchObject({ picklistNo: expect.any(String) });
    await expect(picklist.issueManual({ vendorId, deliveryDate: '2026-11-23', lines: [{ vendorPartId: vpId, boxes: 6 }] }, actor))
      .resolves.toMatchObject({ picklistNo: expect.any(String) });
    // Tanggal kirim Desember tidak boleh memakai PO November.
    await expect(picklist.issueManual({ vendorId, deliveryDate: '2026-12-01', lines: [{ vendorPartId: vpId, boxes: 1 }] }, actor))
      .rejects.toThrow('Tidak ada PO');
  });
  it('menolak PO utuh jika satu item tidak cocok dan tidak menimpa referensi historis', async () => {
    readPeriod.mockResolvedValue([{ ...source, quantity: '20.000' }, { ...source, item: 20, material: 'NOT-MAPPED' }]);
    expect(await service.sync('2026-11')).toMatchObject({ imported: 0, failed: 2 });
    const [header] = await db.select().from(poHeaders).where(eq(poHeaders.sapPoNo, source.poNo));
    const [line] = await db.select().from(poLines).where(eq(poLines.poId, header!.id));
    expect(line!.orderedQty).toBe(10);
    readPeriod.mockResolvedValue([{ ...source, plant: '600' }]);
    expect(await service.sync('2026-11')).toMatchObject({ imported: 0, failed: 1 });
  });
  it('saldo dinonaktifkan pada PO yang ditutup dan bulan kosong tidak menghapus bulan lain', async () => {
    readPeriod.mockResolvedValue([{ ...source, closed: 'X' }]);
    expect(await service.sync('2026-11')).toMatchObject({ imported: 1, failed: 0 });
    const [header] = await db.select().from(poHeaders).where(eq(poHeaders.sapPoNo, source.poNo));
    const [line] = await db.select().from(poLines).where(eq(poLines.poId, header!.id));
    expect(line).toMatchObject({ isActive: false, openQty: 0 });
    readPeriod.mockResolvedValue([]);
    expect(await service.sync('2026-12')).toMatchObject({ fetched: 0, imported: 0 });
    expect((await service.status('2026-11')).count).toBe(1);
  });
  it('daftar membaca perubahan staging langsung tanpa menulis PO lokal, dan tetap menghitung pesanan ARES', async () => {
    const master = { supplierReferences: vi.fn().mockResolvedValue([{ code: source.vendorNo, name: 'Supplier langsung SAP' }]) } as unknown as StagingMasterService;
    const live = new SapPoService(db, { readPeriod } as unknown as SapPoGateway, queue, master);
    const before = await db.select().from(poHeaders).where(eq(poHeaders.sapPoNo, source.poNo));
    readPeriod.mockResolvedValue([{ ...source, quantity: '10.000' }]);
    expect(await live.liveOverview('2026-11', source.vendorNo!)).toMatchObject({
      items: [{ isActive: true, openQty: 10, orderedPcs: 17, remainingPcs: 0 }],
    });
    readPeriod.mockResolvedValue([{ ...source, quantity: '25.000', partName: 'Part staging terbaru', partNoDash: 'PART-DASH' },
      { ...source, poNo: 'VENDOR-LAIN', vendorNo: 'REMOVED' }]);
    expect(await live.liveOverview('2026-11', source.vendorNo!)).toMatchObject({
      suppliers: [{ id: source.vendorNo, name: 'Supplier langsung SAP', itemCount: 1, openQty: 25, orderedPcs: 17, remainingPcs: 8 }],
      items: [{ partName: 'Part staging terbaru', partNo: 'PART-DASH', openQty: 25, orderedPcs: 17, remainingPcs: 8 }], issues: [],
    });
    readPeriod.mockResolvedValue([{ ...source, closed: 'X' }]);
    expect(await live.liveOverview('2026-11')).toMatchObject({ items: [{ isActive: false, openQty: 0, remainingPcs: 0 }] });
    expect(await db.select().from(poHeaders).where(eq(poHeaders.sapPoNo, source.poNo))).toEqual(before);
    expect(Reflect.getMetadata(PERMISSION_KEY, SapController.prototype.livePo)).toBe('outbox.read');
  });
  it('sebelum order, qty dan PO yang hilang disegarkan hanya untuk supplier dan bulan tersebut', async () => {
    const master = { preparePoReferences: vi.fn().mockImplementation(async () => ({
      vendor: (await db.select().from(vendors).where(eq(vendors.id, vendorId)))[0],
      parts: await db.select().from(parts).where(eq(parts.id, partId)),
    })) } as unknown as StagingMasterService;
    const live = new SapPoService(db, { readPeriod } as unknown as SapPoGateway, queue, master);
    readPeriod.mockResolvedValue([{ ...source, quantity: '30.000' }, { ...source, poNo: 'IGNORE-OTHER', vendorNo: 'REMOVED' }]);
    await live.refreshForOrder(vendorId, '2026-11-25');
    const [header] = await db.select().from(poHeaders).where(eq(poHeaders.sapPoNo, source.poNo));
    expect((await db.select().from(poLines).where(eq(poLines.poId, header!.id)))[0]).toMatchObject({ openQty: 30, isActive: true });
    expect(await db.select().from(poHeaders).where(eq(poHeaders.sapPoNo, 'IGNORE-OTHER'))).toHaveLength(0);
    expect(readPeriod).toHaveBeenLastCalledWith('2026-11');
    const picklist = new PicklistService(db, new SequenceService(), queue, new NotifyService(db, queue), packagingFixture, live);
    await expect(picklist.issueManual({ vendorId, deliveryDate: '2026-11-26', lines: [{ vendorPartId: vpId, boxes: 1 }] }, actor))
      .resolves.toMatchObject({ picklistNo: expect.any(String) });
    const before = await db.select().from(picklistHeaders).where(eq(picklistHeaders.vendorId, vendorId));
    readPeriod.mockRejectedValueOnce(new Error('offline'));
    await expect(picklist.issueManual({ vendorId, deliveryDate: '2026-11-26', lines: [{ vendorPartId: vpId, boxes: 1 }] }, actor))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(await db.select().from(picklistHeaders).where(eq(picklistHeaders.vendorId, vendorId))).toEqual(before);
    readPeriod.mockResolvedValue([]);
    await live.refreshForOrder(vendorId, '2026-11-25');
    expect((await db.select().from(poLines).where(eq(poLines.poId, header!.id)))[0]).toMatchObject({ openQty: 0, isActive: false });
    await expect(picklist.issueManual({ vendorId, deliveryDate: '2026-11-26', lines: [{ vendorPartId: vpId, boxes: 1 }] }, actor)).rejects.toThrow('Tidak ada PO');
  });
  it('mengoreksi periode cache sesuai tanggal SAP tanpa mengubah snapshot order atau menggandakan item PO', async () => {
    const [header] = await db.select().from(poHeaders).where(eq(poHeaders.sapPoNo, source.poNo));
    const originalLines = await db.select().from(poLines).where(eq(poLines.poId, header!.id));
    const orders = await db.select().from(picklistLines).where(eq(picklistLines.sapPoNo, source.poNo));
    expect(orders.length).toBeGreaterThan(0);
    await db.update(poHeaders).set({ validFrom: '2026-12-01', validTo: '2026-12-31' }).where(eq(poHeaders.id, header!.id));
    readPeriod.mockResolvedValue([source]);
    expect(await service.sync('2026-11', true)).toMatchObject({ imported: 1, failed: 0 });
    expect((await db.select().from(poHeaders).where(eq(poHeaders.id, header!.id)))[0]!.validFrom).toBe('2026-12-01');
    expect(await service.sync('2026-11')).toMatchObject({ imported: 1, failed: 0 });
    expect((await db.select().from(poHeaders).where(eq(poHeaders.id, header!.id)))[0]).toMatchObject({ validFrom: '2026-11-01', validTo: '2026-11-30' });
    expect((await db.select().from(poLines).where(eq(poLines.poId, header!.id))).map(row => row.id)).toEqual(originalLines.map(row => row.id));
    expect(await db.select().from(picklistLines).where(eq(picklistLines.sapPoNo, source.poNo))).toEqual(orders);
    // Koreksi sumber tanggal dapat memindahkan cache lebih dari satu bulan.
    await db.update(poHeaders).set({ validFrom: '2027-01-01', validTo: '2027-01-31' }).where(eq(poHeaders.id, header!.id));
    expect(await service.sync('2026-11')).toMatchObject({ imported: 1, failed: 0 });
    expect((await db.select().from(poHeaders).where(eq(poHeaders.id, header!.id)))[0]).toMatchObject({ validFrom: '2026-11-01', validTo: '2026-11-30' });
    expect(await db.select().from(picklistLines).where(eq(picklistLines.sapPoNo, source.poNo))).toEqual(orders);
    await db.update(poHeaders).set({ source: 'LOCAL' }).where(eq(poHeaders.id, header!.id));
    expect(await service.sync('2026-11')).toMatchObject({ imported: 0, failed: 1 });
    await db.update(poHeaders).set({ source: 'SAP' }).where(eq(poHeaders.id, header!.id));
  });
  it('setiap order memilih PO sendiri; pilihan bulanan lama diabaikan dan PO habis tidak diganti', async () => {
    const second = { ...source, poNo: `SPB${stamp}`, quantity: '100.000' };
    const master = { supplierReferences: vi.fn().mockResolvedValue([{ code: source.vendorNo, name: 'Supplier pilihan PO' }]) } as unknown as StagingMasterService;
    const live = new SapPoService(db, { readPeriod } as unknown as SapPoGateway, queue, master);
    const picklist = new PicklistService(db, new SequenceService(), queue, new NotifyService(db, queue), packagingFixture);
    readPeriod.mockResolvedValue([{ ...source, quantity: '100.000' }, second]);
    expect((await live.liveOverview('2026-11')).suppliers[0]!.poNos).toEqual([source.poNo, second.poNo]);
    expect(await service.sync('2026-11')).toMatchObject({ imported: 2, failed: 0 });
    await db.insert(settings).values({ key: `PO_SELECTION:2026-11:${source.vendorNo}`, value: source.poNo });
    const input = { vendorId, deliveryDate: '2026-11-27', lines: [{ vendorPartId: vpId, boxes: 1 }] };
    await expect(picklist.issueManual(input, actor)).rejects.toThrow('Pilih satu nomor PO');
    await expect(picklist.issueManual({ ...input, sapPoNo: 'OTHER-PO' }, actor)).rejects.toThrow('tidak aktif');
    await expect(picklist.issueManual({ ...input, deliveryDate: '2026-12-01', sapPoNo: second.poNo }, actor)).rejects.toThrow('bulan pengiriman');
    const issued = await picklist.issueManual({ ...input, sapPoNo: second.poNo }, actor);
    const another = await picklist.issueManual({ ...input, sapPoNo: source.poNo }, actor);
    expect((await db.select().from(picklistLines).where(eq(picklistLines.picklistId, issued.id)))[0]!.sapPoNo).toBe(second.poNo);
    expect((await db.select().from(picklistLines).where(eq(picklistLines.picklistId, another.id)))[0]!.sapPoNo).toBe(source.poNo);
    const [header] = await db.select().from(poHeaders).where(eq(poHeaders.sapPoNo, second.poNo));
    await db.update(poLines).set({ openQty: 0 }).where(eq(poLines.poId, header!.id));
    await expect(picklist.issueManual({ ...input, sapPoNo: second.poNo }, actor)).rejects.toThrow('Tidak ada PO');
    expect((await db.select().from(settings).where(eq(settings.key, `PO_SELECTION:2026-11:${source.vendorNo}`)))[0]!.value).toBe(source.poNo);
  });
  it('jadwal: tarik hanya pada tanggal tarik untuk bulan berikutnya; tanggal dapat diubah dan teraudit', async () => {
    readPeriod.mockClear(); readPeriod.mockResolvedValue([]);
    const before = await service.pullDay();
    const [{ maxId } = { maxId: 0 }] = await db.select({ maxId: sql<number>`coalesce(max(${auditLogs.id}), 0)` }).from(auditLogs);
    try {
      await service.setPullDay(20, actor.userId);
      expect(await service.pullDay()).toBe(20);
      expect(await service.runScheduled(new Date('2026-10-24T01:00:00Z'))).toEqual({ skipped: 'Bukan tanggal tarik PO' });
      expect(readPeriod).not.toHaveBeenCalled();
      expect(await service.runScheduled(new Date('2026-10-20T01:00:00Z'))).toMatchObject({ month: '2026-11', fetched: 0 });
      expect(readPeriod).toHaveBeenLastCalledWith('2026-11');
      const [audit] = await db.select().from(auditLogs).where(and(eq(auditLogs.entity, 'TM_SETTING'), eq(auditLogs.entityId, 'PO_PULL_DAY')))
        .orderBy(desc(auditLogs.id)).limit(1);
      expect(audit).toBeTruthy();
    } finally {
      await db.update(settings).set({ value: String(before) }).where(eq(settings.key, 'PO_PULL_DAY'));
      await db.delete(auditLogs).where(and(eq(auditLogs.entity, 'TM_SETTING'), gt(auditLogs.id, maxId)));
    }
  });
  it('pull false memblokir impor namun mengizinkan pratinjau; permission sinkron khusus', async () => {
    vi.stubEnv('STAGING_PULL_ENABLED', 'false');
    readPeriod.mockClear(); readPeriod.mockResolvedValue([]);
    await expect(service.sync('2026-11')).rejects.toThrow('dinonaktifkan');
    expect(readPeriod).not.toHaveBeenCalled();
    await expect(service.sync('2026-11', true)).resolves.toMatchObject({ preview: true });
    expect(Reflect.getMetadata(PERMISSION_KEY, SapController.prototype.syncPo)).toBe('sap.po.sync');
  });
});
