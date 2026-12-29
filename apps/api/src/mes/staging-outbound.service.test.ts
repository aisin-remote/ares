import { packagingFixture } from '../sap/packaging.fixture';
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, auditLogs, closeDb, consumptions, eq, getDb, inArray, mesCursors, mesFailures,
  orderQueues, parts, plants, queueAdjustments, sql, stockMutations, users, vendorCutoffs, vendorParts, vendors } from '@ares/db';
import { SapOutboundGateway, normalizeOutbound, type SapOutboundRow } from '../sap/sap-outbound.gateway';
import type { StagingDbService } from '../sap/staging-db.service';
import type { StagingMasterService } from '../sap/staging-master.service';
import { StagingOutboundService } from './staging-outbound.service';
import { QueueControlService } from './queue-control.service';
import { MesSyncService } from './mes-sync.service';
import type { QueueService } from '../queue/queue.service';
import type { ConsumptionService } from './consumption.service';
import type { MesGateway } from './mes.gateway';

const stamp = Date.now().toString().slice(-9);
const material = `OUT${stamp}`;
const row: SapOutboundRow = { document: 135, item: 137, material, quantity: 50, uom: 'PC ', plant: '700 ',
  fromSloc: 'WH70 ', toSloc: 'WP70 ', date: '20261203', time: '091101', transaction: 'STRM ', movement: '311 ',
  lineMovement: '', supplierCode: `OV${stamp}`, supplierCount: 1 };

describe('kontrak outbound staging', () => {
  it('qty material langsung, waktu WIB, dan filter WH ke WP; tidak mensyaratkan hasil posting SAP', async () => {
    expect(normalizeOutbound(row)).toMatchObject({ material, quantity: 50, fromSloc: 'WH70', toSloc: 'WP70', occurredAt: new Date('2026-12-03T02:11:01Z') });
    expect(normalizeOutbound({ ...row, document: '135', item: '137' })).toMatchObject({ document: 135, item: 137 });
    let sql = '';
    const params: Record<string, unknown> = {};
    const request = { input(k: string, _t: unknown, v: unknown) { params[k] = v; return this; },
      query: async (text: string) => { sql = text; return { recordset: [row] }; } };
    const gateway = new SapOutboundGateway({ connect: async () => ({ request: () => request }) } as unknown as StagingDbService);
    expect(await gateway.read(100, '2026-12-03', 100)).toEqual([row]);
    expect(params).toEqual({ after: 100, from: '20261203', limit: 100 });
    expect(sql).toContain("H.CHR_TYPE_TRANS = 'STRM'");
    expect(sql).toContain("L.CHR_SLOC_FROM LIKE 'WH__'");
    expect(sql).not.toMatch(/CHR_STATUS|CHR_UPLOAD|CHR_MATDOC|UPDATE|INSERT|DELETE FROM/i);

    for (const key of Object.keys(params)) delete params[key];
    expect(await gateway.readItems([101, 137])).toEqual([row]);
    expect(params).toEqual({ item0: 101, item1: 137 });
    expect(sql).toContain('L.INT_NUMBER_ITEM IN (@item0,@item1)');
    expect(sql).toContain("H.CHR_TYPE_TRANS = 'STRM'");
    sql = '';
    expect(await gateway.readItems([])).toEqual([]);
    expect(sql).toBe('');
  });
  it.each([
    { transaction: 'FGDL' }, { movement: '601' }, { lineMovement: '101' }, { fromSloc: 'FG70' }, { toSloc: 'WH70' },
    { quantity: 0 }, { quantity: 1.5 }, { quantity: -10 }, { supplierCount: 2 }, { supplierCount: 0 },
    { date: '20260230' }, { time: '256000' },
  ])('menolak record tidak sesuai %j', override => expect(() => normalizeOutbound({ ...row, ...override })).toThrow());
});

const db = getDb();
let vendorId: number, partId: number, pairId: number, actor: { userId: number; plantId: number };
const prepare = vi.fn();
const read = vi.fn();
const readItems = vi.fn();
const service = new StagingOutboundService(db, { read, readItems } as unknown as SapOutboundGateway,
  { prepareOutboundReferences: prepare } as unknown as StagingMasterService);
let source: string;
const rows: SapOutboundRow[] = [{ ...row, item: 100 }, { ...row, item: 101, quantity: 25, uom: 'WRONG' }];

beforeAll(async () => {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error('Fixture hanya untuk DB lokal.');
  vi.stubEnv('STAGING_HOST', 'fixture'); vi.stubEnv('STAGING_DATABASE', `fixture-${stamp}`);
  vi.stubEnv('STAGING_PULL_ENABLED', 'true'); vi.stubEnv('STAGING_OUTBOUND_FROM', '2026-12-03'); vi.stubEnv('MES_GATEWAY', 'staging');
  source = service.source;
  const [plant] = await db.select().from(plants).limit(1);
  const [user] = await db.select().from(users).limit(1);
  actor = { userId: user!.id, plantId: plant!.id };
  vendorId = (await db.insert(vendors).values({ sapVendorNo: row.supplierCode, name: 'Outbound fixture', source: 'SAP', plantId: plant!.id }).$returningId())[0]!.id;
  partId = (await db.insert(parts).values({ sapMaterialNo: material, partNo: material, name: 'Outbound part', source: 'SAP', uom: 'PC' }).$returningId())[0]!.id;
  pairId = (await db.insert(vendorParts).values({ vendorId, partId, source: 'SAP', qtyPerBox: 50, backNo: 'OUT' }).$returningId())[0]!.id;
  await db.insert(vendorCutoffs).values({ vendorId, workdays: '1,2,3,4,5', leadDays: 0, arrivalTime: '16:00:00' });
  prepare.mockResolvedValue(pairId);
  read.mockImplementation(async (after: number, _from: string, limit: number) =>
    structuredClone(rows.filter(r => Number(r.item) > after).slice(0, limit)));
  readItems.mockImplementation(async (items: number[]) => structuredClone(rows.filter(r => items.includes(Number(r.item)))));
});

afterAll(async () => {
  const queues = await db.select().from(orderQueues).where(eq(orderQueues.vendorPartId, pairId));
  const events = await db.select().from(consumptions).where(eq(consumptions.componentPartId, partId));
  if (events.length) await db.delete(auditLogs).where(and(eq(auditLogs.entity, 'TT_CONSUMPTION'), inArray(auditLogs.entityId, events.map(r => String(r.id)))));
  await db.delete(stockMutations).where(eq(stockMutations.partId, partId));
  if (queues.length) await db.delete(queueAdjustments).where(inArray(queueAdjustments.queueId, queues.map(r => r.id)));
  await db.delete(consumptions).where(eq(consumptions.componentPartId, partId));
  await db.delete(orderQueues).where(eq(orderQueues.vendorPartId, pairId));
  await db.delete(mesFailures).where(sql`${mesFailures.sourceKey} like ${`${source}:%`}`);
  await db.delete(mesCursors).where(eq(mesCursors.source, source));
  await db.delete(vendorParts).where(eq(vendorParts.id, pairId));
  await db.delete(vendors).where(eq(vendors.id, vendorId));
  await db.delete(parts).where(eq(parts.id, partId));
  vi.unstubAllEnvs(); await closeDb();
});

describe('antrean dari outbound material staging', () => {
  it('50 PC membentuk satu antrean tanpa BOM; baris gagal dicoba ulang setelah master benar tanpa menggandakan qty', async () => {
    expect(await service.sync()).toMatchObject({ fetched: 2, created: 1, duplicates: 0, failures: [{ id: '135/101' }] });
    expect(await service.status()).toMatchObject({ failures: 1, cursor: '101' });
    expect((await db.select().from(orderQueues).where(eq(orderQueues.vendorPartId, pairId)))[0]!.pcs).toBe(50);
    rows[1]!.uom = 'PCS';
    expect(await service.sync()).toMatchObject({ fetched: 1, created: 1, duplicates: 0, failures: [] });
    expect(await service.status()).toMatchObject({ failures: 0, processed: 2, cursor: '101' });
    expect(await service.sync()).toMatchObject({ fetched: 0, created: 0 });
    expect((await db.select().from(orderQueues).where(eq(orderQueues.vendorPartId, pairId)))[0]).toMatchObject({ pcs: 75, cutoffAt: new Date('2026-12-02T17:00:00Z') });
    expect((await db.select().from(stockMutations).where(eq(stockMutations.partId, partId))).map(r => [r.sloc, r.deltaPcs])).toEqual([['WH70', -50], ['WH70', -25]]);
  });
  it('dua worker untuk dokumen yang sama hanya menambah satu kali; perubahan qty tidak ditimpa', async () => {
    const next = { ...row, item: 102, quantity: 10 };
    expect((await Promise.all([service.ingest(next), service.ingest(next)])).sort()).toEqual(['CREATED', 'DUPLICATE']);
    await expect(service.ingest({ ...next, quantity: 20 })).rejects.toThrow('diubah di SAP');
    expect((await db.select().from(orderQueues).where(eq(orderQueues.vendorPartId, pairId)))[0]!.pcs).toBe(85);
  });
  it('cutoff yang sudah terbit dilewati; pembatalan mengembalikan stok ke SLOC asal', async () => {
    await db.update(orderQueues).set({ status: 'CLOSED' }).where(eq(orderQueues.vendorPartId, pairId));
    await service.ingest({ ...row, item: 103, quantity: 20 });
    const [queue] = await db.select().from(orderQueues).where(and(eq(orderQueues.vendorPartId, pairId), eq(orderQueues.status, 'OPEN')));
    expect(queue).toMatchObject({ pcs: 20, cutoffAt: new Date('2026-12-03T17:00:00Z') });
    const [event] = await db.select().from(consumptions).where(eq(consumptions.sourceKey, `${source}:135:103`));
    await new QueueControlService(db, packagingFixture).reverseConsumption(event!.id, 'Uji pembatalan outbound', actor);
    expect((await db.select().from(orderQueues).where(eq(orderQueues.id, queue!.id)))[0]!.pcs).toBe(0);
    expect((await db.select().from(stockMutations).where(eq(stockMutations.partId, partId))).at(-1)).toMatchObject({ sloc: 'WH70', deltaPcs: 20 });
  });
  it('mode staging mengganti jalur produksi dan tidak menerima input fake', async () => {
    const legacy = { ingest: vi.fn() } as unknown as ConsumptionService;
    const mes = new MesSyncService(db, { mode: 'fake' } as MesGateway, legacy, {} as QueueService, service);
    expect(await mes.status()).toMatchObject({ gateway: 'staging', enabled: true, processed: 4 });
    expect(await mes.sync()).toMatchObject({ fetched: 0 });
    expect(legacy.ingest).not.toHaveBeenCalled();
    await expect(mes.addFake({ id: 'fake', partNo: material, qty: 1, line: 'X', producedAt: new Date().toISOString() })).rejects.toThrow('Input uji');
    vi.stubEnv('STAGING_PULL_ENABLED', 'false');
    await expect(service.sync()).rejects.toThrow('dinonaktifkan');
    vi.stubEnv('STAGING_PULL_ENABLED', 'true');
  });
  it('baris gagal tidak menahan baris sehat di belakangnya, termasuk yang datanya rusak', async () => {
    rows.push(
      { ...row, item: 201, supplierCode: null, supplierCount: 0 },
      { ...row, item: 202, material: null as unknown as string },
      { ...row, item: 203, date: '99991231' },
      { ...row, item: 204, quantity: 7 },
    );
    for (let i = 0; i < 4; i++) await service.sync(1);
    expect(await service.status()).toMatchObject({ failures: 3, cursor: '204' });
    const [healthy] = await db.select().from(consumptions).where(eq(consumptions.sourceKey, `${source}:135:204`));
    expect(healthy?.qty).toBe(7);
  });
  it('baris gagal dicoba bergilir dari yang paling lama, sehingga antrean gagal yang panjang tetap kebagian', async () => {
    const failed = () => db.select({ key: mesFailures.sourceKey, error: mesFailures.error }).from(mesFailures)
      .where(sql`${mesFailures.sourceKey} like ${`${source}:%`}`);
    for (const [index, item] of [201, 202, 203].entries())
      await db.update(mesFailures).set({ updatedAt: new Date(Date.UTC(2026, 0, 1, index)) }).where(eq(mesFailures.sourceKey, `${source}:135:${item}`));
    readItems.mockClear();
    for (let i = 0; i < 3; i++) await service.sync(1);
    expect(readItems.mock.calls.map(call => call[0])).toEqual([[201], [202], [203]]);

    // Master supplier dilengkapi: baris 201 masuk sekali, sisanya tetap tercatat gagal.
    Object.assign(rows.find(r => r.item === 201)!, { supplierCode: row.supplierCode, supplierCount: 1 });
    expect(await service.sync()).toMatchObject({ fetched: 3, created: 1 });
    expect((await failed()).map(f => f.key).sort()).toEqual([`${source}:135:202`, `${source}:135:203`]);

    // Baris yang hilang dari staging tetap terlihat; konsumsinya belum tercatat.
    rows.splice(rows.findIndex(r => r.item === 202), 1);
    await service.sync();
    expect((await failed()).find(f => f.key.endsWith(':202'))?.error).toContain('sudah tidak ada di SAP');
  });
});
