import 'reflect-metadata';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, closeDb, eq, getDb, inArray, parts, picklistHeaders, picklistLines, plants, sapOutbox, vendorParts, vendors, type Transaction } from '@ares/db';
import { recordSapOrder, sapOrderSchema, StagingOrderValidationError, validateSapOrder } from './sap-order-outbox';
import { SapWriterService } from './sap-writer.service';
import { SapOutboxService } from './sap-outbox.service';
import { MssqlStagingGateway, type SapGateway } from './sap.gateway';

const db = getDb();
const stamp = Date.now().toString().slice(-7);
let vendorId: number, partId: number, vpId: number, plantId: number;
const orders: number[] = [];
let sequence = 0;
const payload = () => ({ orderNo: '726120300100', supplier: 'B1000', deliveryDate: '2026-12-03', arrivalTime: '16:00:00',
  createdAt: '2026-12-03T01:00:00.000Z', cycle: [1, 1, 0], bin: 1,
  items: [{ line: 1, material: 'Y201JE006', partNo: 'Y201JE006', uom: 'PC', backNo: 'TTI1', qty: 50, boxes: 1, qtyPerBox: 50, poNo: '6100000011', poItem: '00010' }] });

beforeAll(async () => {
  plantId = (await db.insert(plants).values({ code: `Q${stamp}`, name: 'Uji outbox staging' }).$returningId())[0]!.id;
  vendorId = (await db.insert(vendors).values({ sapVendorNo: `S${stamp}`, name: 'Uji outbox order', plantId }).$returningId())[0]!.id;
  partId = (await db.insert(parts).values({ sapMaterialNo: `O${stamp}`, partNo: `O${stamp}`, name: 'Uji part staging' }).$returningId())[0]!.id;
  vpId = (await db.insert(vendorParts).values({ vendorId, partId, backNo: 'TTI1', qtyPerBox: 50 }).$returningId())[0]!.id;
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  if (plantId) await db.delete(sapOutbox).where(eq(sapOutbox.plantId, plantId));
  if (orders.length) {
    await db.delete(sapOutbox).where(and(eq(sapOutbox.sourceTable, 'TT_PICKLIST_H'), inArray(sapOutbox.sourceId, orders)));
    await db.delete(picklistHeaders).where(inArray(picklistHeaders.id, orders));
  }
  if (vpId) await db.delete(vendorParts).where(eq(vendorParts.id, vpId));
  if (partId) await db.delete(parts).where(eq(parts.id, partId));
  if (vendorId) await db.delete(vendors).where(eq(vendors.id, vendorId));
  if (plantId) await db.delete(plants).where(eq(plants.id, plantId));
  await closeDb();
});
async function fixture(tx: Transaction, type: 'MANUAL' | 'CLAIM' = 'MANUAL', revision = 0) {
  const id = (await tx.insert(picklistHeaders).values({
    plantId, vendorId, picklistNo: `7${stamp}${String(++sequence).padStart(2, '0')}00`, revision, type,
    cutoffAt: new Date('2026-12-02T17:00:00Z'), deliveryDate: '2026-12-03', arrivalTime: '16:00:00',
  }).$returningId())[0]!.id;
  await tx.insert(picklistLines).values({ picklistId: id, vendorPartId: vpId, boxOrdered: 1, qtyPerBox: 50, pcs: 50,
    sapPoNo: '6100000011', sapPoItem: '00010' });
  return id;
}
async function create(type: 'MANUAL' | 'CLAIM' = 'MANUAL', revision = 0) {
  const id = await db.transaction(async tx => { const id = await fixture(tx, type, revision); await recordSapOrder(tx, id); return id; });
  orders.push(id); return id;
}
const entries = (id: number) => db.select().from(sapOutbox).where(and(eq(sapOutbox.sourceTable, 'TT_PICKLIST_H'), eq(sapOutbox.sourceId, id)));

describe('snapshot order dan pengiriman staging', () => {
  it('validates column widths, integer quantities and a single PO without truncation', () => {
    vi.stubEnv('STAGING_ORDER_KUB_KANSI', '1');
    expect(validateSapOrder(payload())).toEqual([]);
    const wide = payload(); wide.items[0]!.backNo = 'ABCDEF';
    expect(validateSapOrder(wide).join(' ')).toContain('backNo');
    const mixed = payload(); mixed.items.push({ ...mixed.items[0]!, line: 2, poNo: '6100000010' });
    expect(validateSapOrder(mixed).join(' ')).toContain('satu nomor PO');
    expect(sapOrderSchema.safeParse({ ...payload(), items: [{ ...payload().items[0], qty: -1 }] }).success).toBe(false);
  });

  it('outbox rolls back with the order, and repeated recording keeps one immutable snapshot', async () => {
    vi.stubEnv('STAGING_ORDER_KUB_KANSI', '1');
    let rolledBack = 0;
    await expect(db.transaction(async tx => { rolledBack = await fixture(tx); await recordSapOrder(tx, rolledBack); throw new Error('rollback'); })).rejects.toThrow('rollback');
    expect(await entries(rolledBack)).toHaveLength(0);
    const id = await create();
    const [original] = await entries(id);
    expect(original).toMatchObject({ status: 'PENDING', docType: 'ORDER', movementType: null });
    await db.update(vendorParts).set({ qtyPerBox: 100 }).where(eq(vendorParts.id, vpId));
    await db.transaction(tx => recordSapOrder(tx, id));
    expect(await entries(id)).toEqual([original]);
    await db.update(vendorParts).set({ qtyPerBox: 50 }).where(eq(vendorParts.id, vpId));
  });

  it('holds missing SAP flags, releases after configuration and supports recovery numbers', async () => {
    vi.stubEnv('STAGING_ORDER_KUB_KANSI', '');
    const id = await create('MANUAL', 1);
    const [held] = await entries(id);
    expect(held).toMatchObject({ status: 'HELD', lastError: expect.stringContaining('KUB_KANSI') });
    expect((held!.payload as { orderNo: string }).orderNo.endsWith('01')).toBe(true);
    vi.stubEnv('STAGING_ORDER_KUB_KANSI', '1');
    await new SapOutboxService(db).releaseHeld(plantId);
    expect((await entries(id))[0]!.status).toBe('PENDING');
  });

  it('does not send claims and records cancellation once without rewriting the issue payload', async () => {
    vi.stubEnv('STAGING_ORDER_KUB_KANSI', '1');
    expect(await entries(await create('CLAIM'))).toHaveLength(0);
    const id = await create();
    const snapshot = (await entries(id))[0]!.payload;
    await db.transaction(tx => recordSapOrder(tx, id, true));
    await db.transaction(tx => recordSapOrder(tx, id, true));
    const rows = await entries(id);
    expect(rows).toHaveLength(2);
    expect(rows.find(row => row.docType === 'ORDER')!.status).toBe('SKIPPED');
    expect(rows.find(row => row.docType === 'ORDER_CANCEL')!.payload).toEqual(snapshot);
  });

  it('blocks cancellation during a send and keeps staged orders intact', async () => {
    vi.stubEnv('STAGING_ORDER_KUB_KANSI', '1');
    const id = await create(); const [outbox] = await entries(id);
    await db.update(sapOutbox).set({ status: 'PROCESSING' }).where(eq(sapOutbox.id, outbox!.id));
    await expect(db.transaction(tx => recordSapOrder(tx, id, true))).rejects.toThrow('sedang dikirim');
    await db.update(sapOutbox).set({ status: 'STAGED' }).where(eq(sapOutbox.id, outbox!.id));
    await db.transaction(tx => recordSapOrder(tx, id, true));
    expect((await entries(id)).find(row => row.docType === 'ORDER')!.status).toBe('STAGED');
  });

  it('retries a temporary failure and records STAGED without inventing an SAP document number', async () => {
    vi.stubEnv('STAGING_ORDER_KUB_KANSI', '1');
    const id = await create(); const [outbox] = await entries(id);
    const send = vi.fn().mockRejectedValueOnce(new Error('staging offline')).mockResolvedValue({ status: 'STAGED' });
    const writer = new SapWriterService(db, { mode: 'mssql', enabled: true, send } as SapGateway);
    expect(await writer.flush([outbox!.id])).toMatchObject({ gagal: 1 });
    expect((await entries(id))[0]).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'staging offline' });
    await db.update(sapOutbox).set({ nextAttemptAt: null }).where(eq(sapOutbox.id, outbox!.id));
    expect(await writer.flush([outbox!.id])).toMatchObject({ terkirim: 1 });
    expect((await entries(id))[0]).toMatchObject({ status: 'STAGED', attempts: 2, sapDocNumber: null });
  });

  it('MSSQL worker sends orders while leaving unsupported reversals untouched', async () => {
    vi.stubEnv('STAGING_ORDER_KUB_KANSI', '1');
    const id = await create(); const [order] = await entries(id);
    const reversal = (await db.insert(sapOutbox).values({ plantId, sourceTable: 'TT_RECEIPT_H', sourceId: id,
      docType: 'GR_REVERSAL', movementType: '102', idempotencyKey: `TEST:${stamp}:REV`, payload: {}, occurredAt: new Date() }).$returningId())[0]!.id;
    const send = vi.fn().mockResolvedValue({ status: 'STAGED' });
    const writer = new SapWriterService(db, { mode: 'mssql', enabled: true, supportedDocTypes: new MssqlStagingGateway().supportedDocTypes, send });
    expect(await writer.flush([order!.id, reversal])).toMatchObject({ terkirim: 1, gagal: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect((await db.select().from(sapOutbox).where(eq(sapOutbox.id, reversal)))[0]!.status).toBe('PENDING');
  });

  it('business mapping failures become HELD instead of consuming all technical retries', async () => {
    vi.stubEnv('STAGING_ORDER_KUB_KANSI', '1');
    const id = await create(); const [outbox] = await entries(id);
    const writer = new SapWriterService(db, { mode: 'mssql', enabled: true, send: async () => { throw new StagingOrderValidationError('PO item tidak cocok'); } });
    await writer.flush([outbox!.id]);
    expect((await entries(id))[0]).toMatchObject({ status: 'HELD', nextAttemptAt: null, attempts: 0 });
  });
});
