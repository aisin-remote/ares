import 'reflect-metadata';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, closeDb, consumptions, eq, getDb, inArray, kanbans, orderQueues, parts, picklistHeaders, picklistLines, plants, receiptHeaders, receiptLines, sapOutbox, stockMutations, stockSnapshots, vendorParts, vendors } from '@ares/db';
import { SapOutboxService } from '../sap/sap-outbox.service';
import { StockSnapshotService } from './stock-snapshot.service';

vi.mock('../../../web/node_modules/server-only/index.js', () => ({}));

type Cari = { q?: string; page: number; perPage: number };
type Halaman = { data: Array<{ id: number }>; meta: { page: number; total: number; totalPages: number } };
type StockResult = {
  data: Array<{ partId: number; pcs: number; mutations: number; qtyPerBox: number | null; boxes: number | null; lastAt: Date | string | null }>;
  meta: { total: number; pcs: number; negatif: number; asOf: string | null; totalPages: number };
};
let queries: {
  listPicklists(scope: number | null, opts: Cari & { plantId: number | undefined }): Promise<Halaman>;
  listVendorPartsForVendor(vendorId: number, opts: Cari): Promise<{ data: Array<{ partNo: string }>; meta: Halaman['meta'] }>;
  listConsumptions(opts: Cari & { line?: string }): Promise<Halaman>;
  listConsumptionFailures(opts: Cari): Promise<Halaman>;
  getStockLedger(partId: number, plantId: number, opts: Cari): Promise<{ pcs: number; mutationCount: number; mutations: Array<{ id: number }>; meta: Halaman['meta'] } | null>;
  listStock(opts: { plantId: number; page: number; perPage: number; vendorId?: number; q?: string }): Promise<StockResult>;
  getMasterOptions(entity: string, includeInactive: boolean, ids: readonly number[]): Promise<Array<{ value: number; inactive?: boolean }>>;
  listReceipts(opts: { plantId: number; page: number; perPage: number; status?: 'OPEN' | 'CLOSED' | 'CANCELLED' | 'UNCONFIRMED' }): Promise<{
    data: Array<{ id: number; status: string; boxOrdered: number; boxScanned: number; grStatus: string | null; unconfirmed: boolean }>;
    meta: { total: number; totalPages: number };
  }>;
  getReceiptCounts(plantId: number): Promise<{ terbuka: number; ditutupHariIni: number; boxHariIni: number }>;
  countUnconfirmedReceipts(plantId: number | undefined): Promise<number>;
  getNavNotifications(opts: { role: string; plantId: number; vendorId: number | null; permissions: string[] }): Promise<Array<{ id: string; count: number }>>;
  getDeliveryDateRange(params: { start_date?: string; end_date?: string }): { startDate: string; endDate: string };
  getDashboardSummary(opts: { startDate: string; endDate: string; plantId: number }): Promise<{ deliveryWindow: { start: Date; end: Date } }>;
};
const db = getDb();
const stamp = Date.now().toString().slice(-9);
const plantIds: number[] = [];
const partIds: number[] = [];
const vendorIds: number[] = [];
const picklistIds: number[] = [];
const receiptIds: number[] = [];
const stock = (extra: Partial<{ plantId: number; page: number; perPage: number; vendorId: number; q: string }> = {}) =>
  queries.listStock({ plantId: plantIds[0]!, page: 1, perPage: 25, ...extra });

beforeAll(async () => {
  const owner = new URL(process.env.DATABASE_URL!);
  const reader = new URL(process.env.WEB_DATABASE_URL ?? process.env.DATABASE_URL!);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(owner.hostname)
    || owner.host !== reader.host || owner.pathname !== reader.pathname) {
    throw new Error('Tes fixture hanya boleh memakai database lokal yang sama untuk baca dan tulis.');
  }
  const modulePath = resolve(__dirname, '../../../web/src/lib/queries.ts');
  queries = await import(modulePath);
  for (let i = 0; i < 3; i++) plantIds.push((await db.insert(plants).values({ code: `QP${stamp}${i}`, name: 'Plant uji query' }).$returningId())[0]!.id);
  for (let i = 0; i < 6; i++) partIds.push((await db.insert(parts).values({
    sapMaterialNo: `QP${stamp}${i}`, partNo: `QP${stamp}${i}`, name: `Part query ${i}`,
    source: i < 2 ? 'SAP' : 'LOCAL', isActive: i !== 1,
  }).$returningId())[0]!.id);
  for (let i = 0; i < 2; i++) vendorIds.push((await db.insert(vendors).values({ sapVendorNo: `QV${stamp}${i}`, name: `Vendor query ${i}` }).$returningId())[0]!.id);
  await db.insert(vendorParts).values([
    { vendorId: vendorIds[0]!, partId: partIds[0]!, qtyPerBox: 20, backNo: 'Q1' },
    { vendorId: vendorIds[0]!, partId: partIds[1]!, qtyPerBox: 5, backNo: 'Q2' },
    { vendorId: vendorIds[1]!, partId: partIds[0]!, qtyPerBox: 10, backNo: 'Q1' },
    { vendorId: vendorIds[1]!, partId: partIds[2]!, qtyPerBox: 2, backNo: 'Q3' },
  ]);
  await db.insert(stockSnapshots).values([
    { plantId: plantIds[0]!, partId: partIds[0]!, asOf: '2026-10-01', balancePcs: 50, mutationCount: 1 },
    { plantId: plantIds[0]!, partId: partIds[1]!, asOf: '2026-10-01', balancePcs: 20, mutationCount: 1 },
    { plantId: plantIds[0]!, partId: partIds[0]!, asOf: '2026-10-02', balancePcs: 100, mutationCount: 3, lastAt: new Date('2026-10-01T16:00:00Z') },
    { plantId: plantIds[0]!, partId: partIds[2]!, asOf: '2026-10-02', balancePcs: 0, mutationCount: 0 },
  ]);
  const movement = (part: number, deltaPcs: number, at: string, plant = 0, sloc = 'WH01') => ({
    plantId: plantIds[plant]!, partId: partIds[part]!, sloc, deltaPcs, type: 'ADJUST' as const,
    occurredAt: new Date(at), createdAt: new Date(at),
  });
  await db.insert(stockMutations).values([
    movement(0, 50, '2026-10-01T16:59:59Z'),
    movement(0, 5, '2026-10-01T17:00:00Z'),
    movement(0, -10, '2026-10-02T03:00:00Z'),
    movement(0, 20, '2026-10-02T05:00:00Z', 0, 'WH02'),
    movement(1, -7, '2026-10-02T01:00:00Z'),
    movement(4, 20, '2026-10-01T16:00:00Z'),
    movement(5, 10, '2026-10-02T02:00:00Z'),
    movement(5, -10, '2026-10-02T03:00:00Z'),
    movement(0, 999, '2026-10-02T03:00:00Z', 1),
  ]);
  for (let i = 0; i < 2; i++) picklistIds.push((await db.insert(picklistHeaders).values({
    plantId: plantIds[i]!, vendorId: vendorIds[0]!, picklistNo: `QP${stamp}${i}`, type: 'MANUAL',
    cutoffAt: new Date(), deliveryDate: '2026-10-02', arrivalTime: '08:00:00',
  }).$returningId())[0]!.id);
  const pairs = await db.select({ id: vendorParts.id }).from(vendorParts).where(eq(vendorParts.vendorId, vendorIds[0]!)).orderBy(vendorParts.id);
  const lines = await db.insert(picklistLines).values([
    { picklistId: picklistIds[0]!, vendorPartId: pairs[0]!.id, boxOrdered: 5, qtyPerBox: 20, pcs: 100, sapPoNo: 'QPTEST', sapPoItem: '10' },
    { picklistId: picklistIds[0]!, vendorPartId: pairs[1]!.id, boxOrdered: 200, qtyPerBox: 1, pcs: 200, usesKanban: false, sapPoNo: 'QPTEST', sapPoItem: '20' },
  ]).$returningId();
  const statuses = ['CLOSED', 'OPEN', 'CANCELLED', 'OPEN', 'CLOSED', 'CANCELLED'] as const;
  for (const [i, status] of statuses.entries()) receiptIds.push((await db.insert(receiptHeaders).values({
    plantId: plantIds[0]!, picklistId: picklistIds[0]!, receiptNo: `QR${stamp}${i}`, status,
    closedAt: status === 'CLOSED' ? new Date(Date.now() - (i === 4 ? 3 * 86_400_000 : 0)) : null,
  }).$returningId())[0]!.id);
  receiptIds.push((await db.insert(receiptHeaders).values({
    plantId: plantIds[1]!, picklistId: picklistIds[1]!, receiptNo: `QR${stamp}other`, status: 'OPEN',
  }).$returningId())[0]!.id);
  await db.insert(receiptLines).values([
    { receiptId: receiptIds[0]!, picklistLineId: lines[0]!.id, boxReceived: 2, pcsReceived: 40 },
    { receiptId: receiptIds[4]!, picklistLineId: lines[0]!.id, boxReceived: 3, pcsReceived: 60 },
  ]);
  await db.insert(kanbans).values([0, 1, 2].map(i => ({
    id: `QK${stamp}${i}`, picklistLineId: lines[0]!.id, serial: i + 1,
    receiptId: receiptIds[3]!, status: i === 2 ? 'MISSING' as const : 'RECEIVED' as const,
  })));
});

afterAll(async () => {
  if (receiptIds.length) {
    await db.delete(kanbans).where(inArray(kanbans.receiptId, receiptIds));
    await db.delete(receiptHeaders).where(inArray(receiptHeaders.id, receiptIds));
  }
  if (picklistIds.length) await db.delete(picklistHeaders).where(inArray(picklistHeaders.id, picklistIds));
  if (plantIds.length) {
    await db.delete(stockMutations).where(inArray(stockMutations.plantId, plantIds));
    await db.delete(stockSnapshots).where(inArray(stockSnapshots.plantId, plantIds));
  }
  if (vendorIds.length) {
    await db.delete(vendorParts).where(inArray(vendorParts.vendorId, vendorIds));
    await db.delete(vendors).where(inArray(vendors.id, vendorIds));
  }
  if (partIds.length) await db.delete(parts).where(inArray(parts.id, partIds));
  if (plantIds.length) await db.delete(plants).where(inArray(plants.id, plantIds));
  await closeDb();
});

describe('query halaman master, stok, receiving, dan dashboard', () => {
  it('label master dibatasi ID halaman, termasuk master nonaktif, dan tetap memfilter sumber SAP', async () => {
    const labels = await queries.getMasterOptions('parts', true, partIds);
    expect(labels.map(row => row.value)).toEqual(partIds.slice(0, 2));
    expect(labels[1]?.inactive).toBe(true);
    expect((await queries.getMasterOptions('parts', false, partIds)).map(row => row.value)).toEqual([partIds[0]]);
    expect(await queries.getMasterOptions('parts', true, [])).toEqual([]);
  });

  it('snapshot terbaru + mutasi sejak tengah malam Jakarta, tanpa menghitung snapshot atau mutasi lama dua kali', async () => {
    const result = await stock();
    expect(result.meta).toMatchObject({ total: 4, pcs: 108, negatif: 1, asOf: '2026-10-02' });
    expect(result.data.map(row => [row.partId, row.pcs, row.mutations])).toEqual([
      [partIds[0], 115, 6], [partIds[1], -7, 1], [partIds[2], 0, 0], [partIds[5], 0, 2],
    ]);
    const first = result.data[0]!;
    expect(first).toMatchObject({ qtyPerBox: 10, boxes: 11.5 });
    // Harus Date, bukan teks: teks UTC terbaca sebagai jam lokal di halaman (mundur 7 jam).
    expect(first.lastAt).toEqual(new Date('2026-10-02T05:00:00Z'));
    expect(result.data[2]?.lastAt).toBeNull();
  });

  it('filter supplier dan pencarian memengaruhi daftar maupun seluruh ringkasan', async () => {
    expect((await stock({ vendorId: vendorIds[0]! })).meta).toMatchObject({ total: 2, pcs: 108, negatif: 1 });
    expect((await stock({ vendorId: vendorIds[1]! })).meta).toMatchObject({ total: 2, pcs: 115, negatif: 0 });
    const [part] = await db.select({ partNo: parts.partNo }).from(parts).where(and(eq(parts.id, partIds[1]!)));
    const result = await stock({ q: part!.partNo });
    expect(result.data.map(row => row.partId)).toEqual([partIds[1]]);
    expect(result.meta).toMatchObject({ total: 1, pcs: -7, negatif: 1 });
  });

  it('pagination tidak mengubah ringkasan dan saldo nol tetap ditampilkan', async () => {
    const page = await stock({ page: 2, perPage: 2 });
    expect(page.data.map(row => row.partId)).toEqual([partIds[2], partIds[5]]);
    expect(page.meta).toMatchObject({ total: 4, totalPages: 2, pcs: 108, negatif: 1 });
  });

  it('plant tanpa snapshot menjumlahkan mutasi; plant kosong tidak mengambil data plant lain', async () => {
    const result = await stock({ plantId: plantIds[1]! });
    expect(result.meta).toMatchObject({ asOf: null, total: 1, pcs: 999, negatif: 0 });
    expect(result.data[0]).toMatchObject({ partId: partIds[0], pcs: 999, mutations: 1 });
    const empty = await stock({ plantId: plantIds[2]! });
    expect(empty.data).toEqual([]);
    expect(empty.meta).toMatchObject({ asOf: null, total: 0, pcs: 0, negatif: 0 });
  });

  it('job snapshot menyimpan jam mutasi terakhir apa adanya', async () => {
    const service = new StockSnapshotService(db) as unknown as { freeze(plantId: number, dari: string | null, asOf: string): Promise<number> };
    expect(await service.freeze(plantIds[1]!, null, '2026-10-03')).toBe(1);
    const [row] = await db.select({ lastAt: stockSnapshots.lastAt }).from(stockSnapshots).where(eq(stockSnapshots.plantId, plantIds[1]!));
    expect(row?.lastAt).toEqual(new Date('2026-10-02T03:00:00Z'));
  });

  it('konsumsi yang dicatat setelah snapshot tetap terhitung walau jam produksinya sebelum tengah malam (F-41)', async () => {
    const plantId = plantIds[2]!;
    const service = new StockSnapshotService(db) as unknown as { freeze(plantId: number, dari: string | null, asOf: string): Promise<number> };
    await db.insert(stockMutations).values({ plantId, partId: partIds[0]!, sloc: 'WH01', deltaPcs: 100, type: 'ADJUST',
      occurredAt: new Date('2026-10-05T03:00:00Z'), createdAt: new Date('2026-10-05T03:00:00Z') });
    await service.freeze(plantId, null, '2026-10-06');
    // Produksi 5 Okt 15:00 WIB, baru tiba dari MES 6 Okt 01:30 WIB — setelah snapshot dibuat.
    await db.insert(stockMutations).values({ plantId, partId: partIds[0]!, sloc: 'WH01', deltaPcs: -30, type: 'CONSUMPTION',
      occurredAt: new Date('2026-10-05T01:00:00Z'), createdAt: new Date('2026-10-05T18:30:00Z') });
    expect((await stock({ plantId })).meta).toMatchObject({ asOf: '2026-10-06', pcs: 70 });
    await service.freeze(plantId, '2026-10-06', '2026-10-07');
    const after = await stock({ plantId });
    expect(after.meta).toMatchObject({ asOf: '2026-10-07', pcs: 70 });
    // Jam terakhir tidak mundur ke jam produksi mutasi yang terlambat.
    expect(after.data[0]?.lastAt).toEqual(new Date('2026-10-05T03:00:00Z'));
  });

  it('receiving tetap mengurutkan OPEN dulu, lalu ID terbaru, dengan progres dan pagination yang tepat', async () => {
    const page = (extra: { page?: number; status?: 'OPEN' | 'CLOSED' | 'CANCELLED'; plantId?: number } = {}) =>
      queries.listReceipts({ plantId: plantIds[0]!, page: 1, perPage: 3, ...extra });
    const first = await page();
    expect(first.meta).toMatchObject({ total: 6, totalPages: 2 });
    expect(first.data.map(row => row.id)).toEqual([receiptIds[3], receiptIds[1], receiptIds[5]]);
    expect(first.data[0]).toMatchObject({ boxOrdered: 5, boxScanned: 2, grStatus: null });
    expect((await page({ page: 2 })).data.map(row => row.id)).toEqual([receiptIds[4], receiptIds[2], receiptIds[0]]);
    expect((await page({ status: 'OPEN' })).data.map(row => row.id)).toEqual([receiptIds[3], receiptIds[1]]);
    expect((await page({ status: 'CLOSED' })).data.map(row => row.id)).toEqual([receiptIds[4], receiptIds[0]]);
    expect((await page({ status: 'CANCELLED' })).data.map(row => row.id)).toEqual([receiptIds[5], receiptIds[2]]);
    expect((await page({ plantId: plantIds[1] })).data.map(row => row.id)).toEqual([receiptIds[6]]);
    expect((await page({ page: 99 })).data).toEqual([]);
    expect(await queries.getReceiptCounts(plantIds[0]!)).toEqual({ terbuka: 2, ditutupHariIni: 1, boxHariIni: 2 });
  });

  it('receipt tertutup yang belum dikonfirmasi ditandai sampai dikonfirmasi atau GR-nya keluar; claim tidak ikut', async () => {
    const plantId = plantIds[0]!;
    const [first, last] = [receiptIds[0]!, receiptIds[4]!];
    const flagged = async () => (await queries.listReceipts({ plantId, page: 1, perPage: 25, status: 'UNCONFIRMED' })).data.map(row => row.id);
    const bell = async (role: string, vendorId: number | null = null) =>
      (await queries.getNavNotifications({ role, plantId, vendorId, permissions: ['receipt.close'] })).find(n => n.id === 'receipt-not-confirmed')?.count;
    const all = await queries.listReceipts({ plantId, page: 1, perPage: 25 });
    expect(all.data.filter(row => row.unconfirmed).map(row => row.id)).toEqual([last, first]);
    expect(await flagged()).toEqual([last, first]);
    expect(await queries.countUnconfirmedReceipts(plantId)).toBe(2);
    expect(await queries.countUnconfirmedReceipts(plantIds[1]!)).toBe(0);
    expect(await bell('ppic')).toBe(2);
    expect(await bell('warehouse')).toBeUndefined();
    expect(await bell('supplier', vendorIds[0]!)).toBeUndefined();
    try {
      await db.insert(sapOutbox).values({ plantId, sourceTable: 'TT_RECEIPT_H', sourceId: last, docType: 'GR', movementType: '101',
        idempotencyKey: `QG${stamp}`, status: 'HELD', payload: {}, occurredAt: new Date() });
      expect(await flagged()).toEqual([last, first]);
      await db.update(sapOutbox).set({ status: 'STAGED' }).where(eq(sapOutbox.idempotencyKey, `QG${stamp}`));
      expect(await flagged()).toEqual([first]);
      await db.update(receiptHeaders).set({ confirmedAt: new Date() }).where(eq(receiptHeaders.id, first));
      expect(await queries.countUnconfirmedReceipts(plantId)).toBe(0);
      await db.update(receiptHeaders).set({ confirmedAt: null }).where(eq(receiptHeaders.id, first));
      await db.update(picklistHeaders).set({ type: 'CLAIM' }).where(eq(picklistHeaders.id, picklistIds[0]!));
      expect(await flagged()).toEqual([]);
    } finally {
      await db.delete(sapOutbox).where(eq(sapOutbox.idempotencyKey, `QG${stamp}`));
      await db.update(receiptHeaders).set({ confirmedAt: null }).where(eq(receiptHeaders.id, first));
      await db.update(picklistHeaders).set({ type: 'MANUAL' }).where(eq(picklistHeaders.id, picklistIds[0]!));
    }
  });

  it('rentang dashboard maksimal 31 hari inklusif, termasuk lintas bulan dan tahun kabisat', () => {
    expect(queries.getDeliveryDateRange({ start_date: '2026-01-01', end_date: '2026-01-31' }))
      .toEqual({ startDate: '2026-01-01', endDate: '2026-01-31' });
    expect(queries.getDeliveryDateRange({ start_date: '2000-01-01', end_date: '2030-01-01' }))
      .toEqual({ startDate: '2000-01-01', endDate: '2000-01-31' });
    expect(queries.getDeliveryDateRange({ start_date: '2024-02-29', end_date: '2024-04-30' }))
      .toEqual({ startDate: '2024-02-29', endDate: '2024-03-30' });
    expect(queries.getDeliveryDateRange({ start_date: '2026-10-02', end_date: '2026-10-02' }))
      .toEqual({ startDate: '2026-10-02', endDate: '2026-10-02' });
  });

  it('tanggal tidak valid dan terbalik kembali ke minggu berjalan, mengikuti tanggal Jakarta', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-29T18:00:00Z'));
    try {
      const week = { startDate: '2026-11-30', endDate: '2026-12-06' };
      expect(queries.getDeliveryDateRange({})).toEqual(week);
      expect(queries.getDeliveryDateRange({ start_date: '2026-12-06', end_date: '2026-11-30' })).toEqual(week);
      expect(queries.getDeliveryDateRange({ start_date: '2026-02-30', end_date: 'invalid' })).toEqual(week);
      expect(queries.getDeliveryDateRange({ start_date: '2026-13-01', end_date: '9999-12-31' })).toEqual(week);
    } finally { vi.useRealTimers(); }
  });

  it('query dashboard juga membatasi rentang sebelum membaca dan mengembangkan jadwal', async () => {
    const result = await queries.getDashboardSummary({ startDate: '2000-01-01', endDate: '2030-01-01', plantId: plantIds[0]! });
    expect(result.deliveryWindow.start.toISOString()).toBe('1999-12-31T17:00:00.000Z');
    expect(result.deliveryWindow.end.toISOString()).toBe('2000-01-31T17:00:00.000Z');
  });

  it('daftar order dicari di server menurut nomor, supplier, PO, dan part, tetap di dalam scope supplier dan pabrik', async () => {
    const cari = async (q: string, scope: number | null = null) =>
      (await queries.listPicklists(scope, { plantId: plantIds[0], page: 1, perPage: 25, q })).data.map(row => row.id);
    for (const q of [`qp${stamp}0`, 'vendor query 0', 'QPTEST', 'part query 1']) expect(await cari(q)).toEqual([picklistIds[0]]);
    expect(await cari('part query 5')).toEqual([]);
    // Tanda % dan _ dari pengguna adalah huruf biasa, bukan "cocok semua".
    expect(await cari('%')).toEqual([]);
    expect(await cari('QPTEST', vendorIds[1]!)).toEqual([]);
    const kedua = await queries.listPicklists(vendorIds[0]!, { plantId: undefined, page: 2, perPage: 1, q: stamp });
    expect(kedua.data.map(row => row.id)).toEqual([picklistIds[0]]);
    expect(kedua.meta).toMatchObject({ page: 2, total: 2, totalPages: 2 });
  });

  it('buku mutasi dan part supplier dibagi per halaman; pencarian tidak mengubah saldo', async () => {
    const [plantId, partId] = [plantIds[1]!, partIds[3]!];
    const [line] = await db.select({ id: receiptLines.id }).from(receiptLines).where(eq(receiptLines.receiptId, receiptIds[0]!));
    await db.insert(stockMutations).values([
      { plantId, partId, sloc: 'WH01', deltaPcs: 40, type: 'RECEIPT' as const, refTable: 'TT_RECEIPT_L', refId: line!.id, occurredAt: new Date('2026-10-02T01:00:00Z') },
      { plantId, partId, sloc: 'WH01', deltaPcs: -5, type: 'ADJUST' as const, note: 'Rusak 100%', occurredAt: new Date('2026-10-02T02:00:00Z') },
      { plantId, partId, sloc: 'WH02', deltaPcs: 1, type: 'ADJUST' as const, note: 'Hitung ulang', occurredAt: new Date('2026-10-02T03:00:00Z') },
    ]);
    const ledger = async (q?: string, page = 1, perPage = 25) => (await queries.getStockLedger(partId, plantId, { q, page, perPage }))!;
    expect(await ledger(undefined, 2, 2)).toMatchObject({ pcs: 36, mutationCount: 3, meta: { total: 3, totalPages: 2 }, mutations: [{ deltaPcs: 40, receiptNo: `QR${stamp}0` }] });
    expect(await ledger(`QR${stamp}0`)).toMatchObject({ pcs: 36, mutationCount: 3, meta: { total: 1 }, mutations: [{ deltaPcs: 40 }] });
    expect((await ledger('wh02')).meta.total).toBe(1);
    expect((await ledger('%')).mutations).toMatchObject([{ note: 'Rusak 100%' }]);

    await db.update(vendorParts).set({ source: 'SAP' }).where(inArray(vendorParts.vendorId, vendorIds));
    const milik = (q?: string, page = 1) => queries.listVendorPartsForVendor(vendorIds[0]!, { q, page, perPage: 1 });
    expect(await milik(undefined, 2)).toMatchObject({ data: [{ partNo: `QP${stamp}1` }], meta: { total: 2, totalPages: 2 } });
    expect((await milik('q2')).data).toMatchObject([{ partNo: `QP${stamp}1` }]);
    // Q3 milik supplier lain.
    expect((await milik('Q3')).meta.total).toBe(0);
  });

  it('konsumsi dan outbox SAP dibagi per halaman dan bisa dicari', async () => {
    const [pair] = await db.select({ id: vendorParts.id }).from(vendorParts)
      .where(and(eq(vendorParts.vendorId, vendorIds[0]!), eq(vendorParts.partId, partIds[0]!)));
    // CLOSED dan SKIPPED: tidak ikut diproses worker yang sedang berjalan.
    const [queue] = await db.insert(orderQueues).values({ vendorPartId: pair!.id, cutoffAt: new Date('2026-10-02T00:00:00Z'), pcs: 30, status: 'CLOSED' }).$returningId();
    try {
      await db.insert(consumptions).values([1, 2, 3].map(n => ({ sourceKey: `QK${stamp}:${n}`, sourceRecordKey: `QK${stamp}`, parentPartId: partIds[4]!,
        componentPartId: partIds[0]!, qty: n * 10, line: `L${n}`, occurredAt: new Date(`2026-10-02T0${n}:00:00Z`), queueId: queue!.id })));
      const konsumsi = (q: string, page = 1, line?: string) => queries.listConsumptions({ q, page, perPage: 2, line });
      expect(await konsumsi(`QP${stamp}4`)).toMatchObject({ data: [{ qty: 30 }, { qty: 20 }], meta: { total: 3, totalPages: 2 } });
      expect(await konsumsi(`QP${stamp}0`, 2)).toMatchObject({ data: [{ qty: 10 }] });
      expect((await konsumsi(`QK${stamp}`, 1, 'L2')).data).toMatchObject([{ qty: 20 }]);
      expect((await konsumsi(`tidak ada ${stamp}`)).data).toEqual([]);
      expect((await queries.listConsumptionFailures({ q: `tidak ada ${stamp}`, page: 1, perPage: 25 })).meta).toMatchObject({ total: 0, totalPages: 1 });

      await db.insert(sapOutbox).values(['A', 'B'].map(kode => ({ plantId: plantIds[2]!, sourceTable: 'UJI', sourceId: kode === 'A' ? 1 : 2, docType: 'GR',
        idempotencyKey: `QX${stamp}${kode}`, status: 'SKIPPED' as const, payload: {}, occurredAt: new Date(), lastError: kode === 'B' ? `Gagal ${stamp}` : null })));
      const outbox = new SapOutboxService(db);
      expect((await outbox.list({ page: 1, perPage: 25, q: `qx${stamp}a` })).data.map(row => row.idempotencyKey)).toEqual([`QX${stamp}A`]);
      expect((await outbox.list({ page: 1, perPage: 25, q: `Gagal ${stamp}` })).data.map(row => row.idempotencyKey)).toEqual([`QX${stamp}B`]);
      expect((await outbox.list({ page: 1, perPage: 1, q: `QX${stamp}` })).meta).toMatchObject({ total: 2, totalPages: 2 });
    } finally {
      await db.delete(sapOutbox).where(inArray(sapOutbox.idempotencyKey, [`QX${stamp}A`, `QX${stamp}B`]));
      await db.delete(consumptions).where(eq(consumptions.queueId, queue!.id));
      await db.delete(orderQueues).where(eq(orderQueues.id, queue!.id));
    }
  });
});
