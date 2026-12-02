import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDb, eq, getDb, inArray, parts, poHeaders, poLines, vendorCutoffs, vendorParts, vendors } from '@ares/db';
import type { LivePoOverview, SupplierOrderStandard } from '@ares/contracts';

vi.mock('../../../web/node_modules/server-only/index.js', () => ({}));
const source = vi.hoisted(() => ({ items: [] as LivePoOverview['items'], suppliers: [] as SupplierOrderStandard[], calls: [] as string[], selectedPoNo: null as string | null, poUnavailable: false }));
vi.mock('../../../web/src/lib/api.ts', () => ({ apiFetch: vi.fn(async (path: string) => {
  source.calls.push(path);
  if (source.poUnavailable && path.startsWith('/sap/po/live')) throw new Error('offline');
  return path === '/sap/master/standards' ? source.suppliers : { items: source.items, suppliers: [{ id: source.items[0]?.vendorId, selectedPoNo: source.selectedPoNo, poNos: [...new Set(source.items.map(row => row.sapPoNo))] }] };
}) }));
const db = getDb(), stamp = Date.now().toString().slice(-8), code = `LP${stamp}`, material = `LM${stamp}`;
let vendorId: number, pairId: number, missingPairId: number, poId: number;
const partIds: number[] = [];
let queries: {
  getOrderOptions(now?: Date): Promise<Array<{ id: number | null; name: string; sapVendorNo: string; setupIssues: string[]; suggestedDelivery: { deliveryDate: string } | null; parts: Array<{ id: number; poWindows: unknown[] }> }>>;
  getLiveOrderPo(vendorId: number, deliveryDate: string): Promise<Record<number, unknown[]>>;
  getCutoffPoPreview(vendorId: number, cutoff: Date): Promise<{ po: Record<number, { sapPoNo: string; remainingPcs: number } | null> }>;
};
let getReadiness: (month: string, now?: Date) => Promise<Array<{ vendor: { sapVendorNo: string }; ready: boolean; steps: Array<{ key: string; status: string }> }>>;
beforeAll(async () => {
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(new URL(process.env.DATABASE_URL!).hostname)) throw new Error('Fixture hanya untuk DB lokal.');
  queries = await import(resolve(__dirname, '../../../web/src/lib/queries.ts'));
  getReadiness = (await import(resolve(__dirname, '../../../web/src/lib/supplier-readiness.ts'))).getSupplierReadiness;
  vendorId = (await db.insert(vendors).values({ sapVendorNo: code, name: 'Nama lama lokal', source: 'SAP', deliveryDays: '1,2,3,4,5' }).$returningId())[0]!.id;
  for (const suffix of ['', 'X']) partIds.push((await db.insert(parts).values({ sapMaterialNo: material + suffix, partNo: material + suffix, name: 'Part preview', source: 'SAP' }).$returningId())[0]!.id);
  pairId = (await db.insert(vendorParts).values({ vendorId, partId: partIds[0]!, source: 'SAP', qtyPerBox: 1, backNo: 'LPO' }).$returningId())[0]!.id;
  missingPairId = (await db.insert(vendorParts).values({ vendorId, partId: partIds[1]!, source: 'SAP', qtyPerBox: 1, backNo: 'LPO-X' }).$returningId())[0]!.id;
  await db.insert(vendorCutoffs).values({ vendorId, workdays: '1,2,3,4,5', leadDays: 1, arrivalTime: '14:00:00' });
  source.suppliers = [{ id: code, name: 'Nama terbaru staging', sapVendorNo: code, parts: [{ id: `${code}|${material}`, partNo: material, partName: 'Part preview', backNo: 'LPO', qtyPerKanban: 1, usesKanban: true, uom: 'PC', standardKanban: null }] }];
  source.selectedPoNo = `LP1${stamp}`;
  source.items = [{ vendorId: code, sapPoNo: `LP1${stamp}`, source: 'SAP', item: '00010', material, partNo: material, partName: 'Part preview', uom: 'PC', validFrom: '2026-11-01', validTo: '2026-11-30', openQty: 100, remainingPcs: 75, orderedPcs: 25, isActive: true, syncedAt: new Date().toISOString() }];
});
afterAll(async () => {
  if (vendorId) {
    await db.delete(vendorCutoffs).where(eq(vendorCutoffs.vendorId, vendorId));
    await db.delete(vendorParts).where(eq(vendorParts.vendorId, vendorId));
    await db.delete(poHeaders).where(eq(poHeaders.vendorId, vendorId));
    await db.delete(vendors).where(eq(vendors.id, vendorId));
  }
  if (partIds.length) await db.delete(parts).where(inArray(parts.id, partIds));
  await closeDb();
});
describe('pratinjau PO form order memakai staging', () => {
  it('opsi order menyaring supplier dan pasangan part dengan sumber staging', async () => {
    const options = await queries.getOrderOptions();
    expect(options).toMatchObject([{ id: vendorId, name: 'Nama terbaru staging', parts: [{ id: pairId, poWindows: [] }] }]);
    expect(options).toHaveLength(1); expect(options[0]!.parts).toHaveLength(1);
    expect(options[0]!.setupIssues).toEqual([]);
  });
  it('supplier staging tanpa profil ARES tetap tampil dengan kebutuhan setup, tanpa membuat master saat dibaca', async () => {
    const freshCode = `NEW${stamp}`;
    source.suppliers.push({ id: freshCode, sapVendorNo: freshCode, name: 'AAA Supplier baru staging',
      parts: [{ id: `${freshCode}|NEW-PART`, partNo: 'NEW-PART', partName: 'Part baru',
        usesKanban: true, qtyPerKanban: 0, backNo: '', uom: 'PC', standardKanban: null }] });
    try {
      const options = await queries.getOrderOptions();
      const fresh = options.find(row => row.sapVendorNo === freshCode)!;
      expect(fresh).toMatchObject({ id: null, name: 'AAA Supplier baru staging', parts: [] });
      expect(options[0]!.id).toBe(vendorId);
      expect(fresh.setupIssues.join(' ')).toContain('pengaturan supplier');
      expect(fresh.setupIssues.join(' ')).toContain('Cutoff Supplier');
      expect(fresh.setupIssues.join(' ')).toContain('qty per kanban dan back number');
      expect(fresh.setupIssues.join(' ')).toContain('Part Supplier');
      expect(await db.select().from(vendors).where(eq(vendors.sapVendorNo, freshCode))).toHaveLength(0);
      source.suppliers.at(-1)!.parts[0]!.usesKanban = false;
      expect((await queries.getOrderOptions()).find(row => row.sapVendorNo === freshCode)!.setupIssues.join(' ')).not.toContain('qty per kanban');
      const readiness = await getReadiness('2026-11', new Date('2026-11-23T03:00:00Z'));
      expect(readiness.find(row => row.vendor.sapVendorNo === freshCode)!.steps.find(step => step.key === 'kanban')!.status).toBe('SKIPPED');
      expect(readiness[0]).toMatchObject({ vendor: { sapVendorNo: code }, ready: true });
      source.suppliers.at(-1)!.parts = [];
      expect((await queries.getOrderOptions()).find(row => row.sapVendorNo === freshCode)!.setupIssues.join(' ')).toContain('pasangan part aktif dari SAP');
    } finally { source.suppliers.pop(); }
  });
  it('saran tanggal konsisten dengan kalender dan PO gagal dibaca tidak dianggap siap', async () => {
    const options = await queries.getOrderOptions(new Date('2026-11-27T03:00:00Z'));
    expect(options[0]!.suggestedDelivery?.deliveryDate).toBe('2026-11-30');
    source.poUnavailable = true;
    try {
      const row = (await getReadiness('2026-11', new Date('2026-11-23T03:00:00Z')))[0]!;
      expect(row.ready).toBe(false);
      expect(row.steps.find(step => step.key === 'po')!.status).toBe('UNKNOWN');
    } finally { source.poUnavailable = false; }
  });
  it('profil lokal yang nonaktif atau bukan sumber SAP tidak menyembunyikan supplier aktif dari staging', async () => {
    await db.update(vendors).set({ isActive: false }).where(eq(vendors.id, vendorId));
    try {
      const selected = (await queries.getOrderOptions()).find(row => row.sapVendorNo === code)!;
      expect(selected).toMatchObject({ id: null, name: 'Nama terbaru staging', parts: [] });
      expect(selected.setupIssues.join(' ')).toContain('pengaturan supplier');
      await db.update(vendors).set({ isActive: true, source: 'LOCAL' }).where(eq(vendors.id, vendorId));
      expect((await queries.getOrderOptions()).find(row => row.sapVendorNo === code)).toMatchObject({ id: null, name: 'Nama terbaru staging' });
    } finally { await db.update(vendors).set({ isActive: true, source: 'SAP' }).where(eq(vendors.id, vendorId)); }
  });
  it('PO yang belum ada di cache langsung dapat dipakai sebagai preview tanpa menulis cache', async () => {
    expect(await queries.getLiveOrderPo(vendorId, '2026-11-25')).toMatchObject({ [pairId]: [{ sapPoNo: `LP1${stamp}`, openQty: 100, remainingPcs: 75 }], [missingPairId]: [] });
    expect(source.calls.at(-1)).toBe(`/sap/po/live?month=2026-11&supplier=${code}`);
    expect(await db.select().from(poHeaders).where(eq(poHeaders.vendorId, vendorId))).toHaveLength(0);
  });
  it('pilihan PO supplier mengalahkan default part lama; qty, bulan, dan status mengikuti staging', async () => {
    poId = (await db.insert(poHeaders).values({ vendorId, sapPoNo: `LP2${stamp}`, source: 'SAP', validFrom: '2026-11-01', validTo: '2026-11-30' }).$returningId())[0]!.id;
    const lineId = (await db.insert(poLines).values({ poId, partId: partIds[0]!, item: '00010', openQty: 999, orderedQty: 999, balanceVerified: true, syncedAt: new Date() }).$returningId())[0]!.id;
    await db.update(vendorParts).set({ poItemDefaultId: lineId }).where(eq(vendorParts.id, pairId));
    source.items.push({ ...source.items[0]!, sapPoNo: `LP2${stamp}`, openQty: 20, remainingPcs: 15, orderedPcs: 5 });
    expect(await queries.getLiveOrderPo(vendorId, '2026-11-25')).toMatchObject({ [pairId]: [{ sapPoNo: `LP1${stamp}`, openQty: 100 }] });
    source.selectedPoNo = `LP2${stamp}`;
    expect(await queries.getLiveOrderPo(vendorId, '2026-11-25')).toMatchObject({ [pairId]: [{ sapPoNo: `LP2${stamp}`, openQty: 20, remainingPcs: 15 }] });
    source.items[1]!.isActive = false;
    source.selectedPoNo = null;
    await expect(queries.getLiveOrderPo(vendorId, '2026-11-25')).rejects.toThrow('Pilih satu nomor PO');
    source.selectedPoNo = `LP1${stamp}`;
    expect(await queries.getLiveOrderPo(vendorId, '2026-11-25')).toMatchObject({ [pairId]: [{ sapPoNo: `LP1${stamp}` }] });
    expect(await queries.getLiveOrderPo(vendorId, '2026-12-02')).toMatchObject({ [pairId]: [] });
    const result = await queries.getCutoffPoPreview(vendorId, new Date('2026-11-23T17:00:00Z'));
    expect(result.po[pairId]).toMatchObject({ sapPoNo: `LP1${stamp}`, remainingPcs: 75 });
    expect((await db.select().from(poLines).where(eq(poLines.id, lineId)))[0]?.openQty).toBe(999);
  });
});
