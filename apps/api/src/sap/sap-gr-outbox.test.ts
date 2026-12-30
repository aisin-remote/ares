import { packagingFixture } from '../sap/packaging.fixture';
import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { and, closeDb, eq, getDb, inArray, parts, picklistHeaders, picklistLines, plants, poHeaders, poLines,
  receiptHeaders, receiptLines, sapOutbox, stockMutations, auditLogs, users, vendorParts, vendors } from '@ares/db';
import { SapOutboxService } from './sap-outbox.service';
import { SapWriterService } from './sap-writer.service';
import { MssqlStagingGateway } from './sap.gateway';
import { sapGrSchema, StagingGrValidationError } from './sap-gr.gateway';
import { ReceivingService } from '../receiving/receiving.service';
import { PicklistService } from '../picklist/picklist.service';
import { JOBS, QUEUES } from '../queue/queue.constants';
import type { StagingGrRow } from '@ares/domain';

const db = getDb();
const stamp = Date.now().toString().slice(-9);
let plantId: number, vendorId: number, userId: number, orderId: number, receiptId: number, poId: number;
let partIds: number[] = [], pairIds: number[] = [];
const jobs: Array<{ queue: string; job: string; data: unknown }> = [];
const collector = new SapOutboxService(db);
let queueFails = false;
const queue = { add: async (queue: string, job: string, data: unknown) => {
  if (queueFails) throw new Error('Redis sedang offline');
  jobs.push({ queue, job, data });
} };
const receiving = new ReceivingService(db, {} as never, queue as never,
  new PicklistService(db, {} as never, queue as never, {} as never, packagingFixture));

beforeAll(async () => {
  plantId = (await db.insert(plants).values({ code: `G${stamp}`, name: 'Uji receiving ke staging' }).$returningId())[0]!.id;
  userId = (await db.insert(users).values({ npk: `GR${stamp}`, name: 'Uji penerimaan', plantId }).$returningId())[0]!.id;
  vendorId = (await db.insert(vendors).values({ sapVendorNo: `V${stamp.slice(-7)}`, name: 'Uji supplier GR', plantId }).$returningId())[0]!.id;
  partIds = (await db.insert(parts).values(['PC', 'KG', 'PC'].map((uom, index) => ({
    sapMaterialNo: `G${stamp}${index}`, partNo: `G${stamp}${index}`, name: 'Uji part GR', uom,
  }))).$returningId()).map(row => row.id);
  pairIds = (await db.insert(vendorParts).values(partIds.map(partId => ({ vendorId, partId, usesKanban: false, qtyPerBox: 1, backNo: '-' })))
    .$returningId()).map(row => row.id);
  poId = (await db.insert(poHeaders).values({ sapPoNo: `6${stamp}`, vendorId, validFrom: '2026-12-01', validTo: '2026-12-31' }).$returningId())[0]!.id;
  await db.insert(poLines).values(partIds.map((partId, index) => ({ poId, partId, item: String((index + 1) * 10).padStart(5, '0'),
    openQty: 1000, balanceVerified: true, isActive: true, syncedAt: new Date() })));
  orderId = (await db.insert(picklistHeaders).values({ plantId, vendorId, picklistNo: `7${stamp}00`, type: 'MANUAL',
    status: 'SHIPPED', deliveryDate: '2026-12-04', cutoffAt: new Date('2026-12-04T00:00:00Z'), arrivalTime: '16:00:00' }).$returningId())[0]!.id;
  const amounts = [50, 225, 0];
  const lines = await db.insert(picklistLines).values(pairIds.map((vendorPartId, index) => ({
    picklistId: orderId, vendorPartId, boxOrdered: amounts[index]!, boxShipped: amounts[index]!, qtyPerBox: 1,
    usesKanban: false, pcs: amounts[index]!, sapPoNo: `6${stamp}`, sapPoItem: String((index + 1) * 10).padStart(5, '0'),
  }))).$returningId();
  receiptId = (await db.insert(receiptHeaders).values({ plantId, picklistId: orderId, receiptNo: `RCP-G${stamp}` }).$returningId())[0]!.id;
  await db.insert(receiptLines).values(lines.map((line, index) => ({ receiptId, picklistLineId: line.id, boxReceived: 0, pcsReceived: amounts[index]! })));
});

afterAll(async () => {
  if (plantId) {
    await db.delete(sapOutbox).where(eq(sapOutbox.plantId, plantId));
    await db.delete(stockMutations).where(eq(stockMutations.plantId, plantId));
  }
  if (userId) await db.delete(auditLogs).where(eq(auditLogs.userId, userId));
  if (receiptId) { await db.delete(receiptLines).where(eq(receiptLines.receiptId, receiptId)); await db.delete(receiptHeaders).where(eq(receiptHeaders.id, receiptId)); }
  if (orderId) await db.delete(picklistHeaders).where(eq(picklistHeaders.id, orderId));
  if (poId) { await db.delete(poLines).where(eq(poLines.poId, poId)); await db.delete(poHeaders).where(eq(poHeaders.id, poId)); }
  if (pairIds.length) await db.delete(vendorParts).where(inArray(vendorParts.id, pairIds));
  if (partIds.length) await db.delete(parts).where(inArray(parts.id, partIds));
  if (vendorId) await db.delete(vendors).where(eq(vendors.id, vendorId));
  if (userId) await db.delete(users).where(eq(users.id, userId));
  if (plantId) await db.delete(plants).where(eq(plants.id, plantId));
  await closeDb();
});

describe('receiving → outbox GR → writer', () => {
  it('simpan penerimaan langsung mengonfirmasi dan mengantrekan SAP (satu langkah)', async () => {
    await receiving.close(receiptId, undefined, { userId, plantId, role: 'admin' });
    expect(jobs).toContainEqual({ queue: QUEUES.SAP, job: JOBS.COLLECT_SAP_OUTBOX, data: { receiptId } });
    const [saved] = await db.select().from(receiptHeaders).where(eq(receiptHeaders.id, receiptId));
    expect(saved).toMatchObject({ status: 'CLOSED', confirmedById: userId });
    expect(saved?.confirmedAt).toEqual(saved?.closedAt);
  });

  it('menolak konfirmasi sesi OPEN/CANCELLED, claim, dan penerimaan di luar plant petugas', async () => {
    for (const status of ['OPEN', 'CANCELLED'] as const) {
      await db.update(receiptHeaders).set({ status }).where(eq(receiptHeaders.id, receiptId));
      try { await expect(receiving.confirm(receiptId, { userId, plantId })).rejects.toThrow('Simpan penerimaan'); }
      finally { await db.update(receiptHeaders).set({ status: 'CLOSED' }).where(eq(receiptHeaders.id, receiptId)); }
    }
    await expect(receiving.confirm(receiptId, { userId, plantId: plantId + 10000, role: 'ppic' })).rejects.toThrow('tidak ditemukan');
    await db.update(picklistHeaders).set({ type: 'CLAIM' }).where(eq(picklistHeaders.id, orderId));
    try { await expect(receiving.confirm(receiptId, { userId, plantId })).rejects.toThrow('claim'); }
    finally { await db.update(picklistHeaders).set({ type: 'MANUAL' }).where(eq(picklistHeaders.id, orderId)); }
  });

  it('antrean lama serta retry manual tidak dapat melewati konfirmasi', async () => {
    // Receipt lama yang ditutup sebelum konfirmasi digabung ke penyimpanan.
    await db.update(receiptHeaders).set({ confirmedAt: null, confirmedById: null }).where(eq(receiptHeaders.id, receiptId));
    jobs.length = 0;
    const id = (await db.insert(sapOutbox).values({ plantId, sourceTable: 'TT_RECEIPT_H', sourceId: receiptId,
      docType: 'GR', movementType: '101', idempotencyKey: `RCP-G${stamp}`, payload: {}, occurredAt: new Date() }).$returningId())[0]!.id;
    const send = vi.fn().mockResolvedValue({ status: 'STAGED' });
    const writer = new SapWriterService(db, { mode: 'mssql', enabled: true, send });
    await writer.flush([id], plantId);
    expect(send).not.toHaveBeenCalled();
    const [held] = await db.select().from(sapOutbox).where(eq(sapOutbox.id, id));
    expect(held).toMatchObject({ status: 'HELD', attempts: 0, lastError: expect.stringContaining('belum dikonfirmasi') });
    expect(await collector.retry([id], userId, plantId)).toMatchObject({ diulang: 0, tetapDitahan: 1 });
    expect(await collector.releaseHeld(plantId)).toMatchObject({ dilepas: 0 });
  });

  it('konfirmasi tersimpan saat Redis gagal, idempoten, dan hanya qty aktual positif yang dikirim sekali', async () => {
    queueFails = true;
    let first: Awaited<ReturnType<ReceivingService['confirm']>>;
    try { first = await receiving.confirm(receiptId, { userId, plantId: plantId + 10000, role: 'admin' }); }
    finally { queueFails = false; }
    const second = await receiving.confirm(receiptId, { userId, plantId });
    expect(second.confirmedAt).toBe(first!.confirmedAt);
    const [confirmed] = await db.select().from(receiptHeaders).where(eq(receiptHeaders.id, receiptId));
    expect(confirmed?.confirmedById).toBe(userId);
    const audits = await db.select().from(auditLogs).where(and(eq(auditLogs.userId, userId), eq(auditLogs.action, 'CONFIRM')));
    expect(audits).toHaveLength(1);
    expect(await db.select().from(stockMutations).where(eq(stockMutations.plantId, plantId))).toHaveLength(2);
    expect(jobs).toContainEqual({ queue: QUEUES.SAP, job: JOBS.COLLECT_SAP_OUTBOX, data: { receiptId } });
    await collector.collect(plantId, receiptId);
    await collector.collect(plantId, receiptId);
    await collector.releaseHeld(plantId);
    const rows = await db.select().from(sapOutbox).where(and(eq(sapOutbox.plantId, plantId), eq(sapOutbox.docType, 'GR')));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'PENDING', movementType: '101' });
    const snapshot = sapGrSchema.parse(rows[0]!.payload);
    expect(snapshot.items.map(item => [item.qty, item.uom])).toEqual([[50, 'PC'], [225, 'KG']]);
    expect(snapshot).toMatchObject({ vendorName: 'Uji supplier GR', bin: 1, retribe: false });
    expect(snapshot.retribeDate).toBeUndefined();
    const send = vi.fn().mockResolvedValue({ status: 'STAGED' });
    const writer = new SapWriterService(db, { mode: 'mssql', enabled: true,
      supportedDocTypes: new MssqlStagingGateway().supportedDocTypes, send });
    expect(await writer.flush([rows[0]!.id], plantId)).toMatchObject({ terkirim: 1 });
    await writer.flush([rows[0]!.id], plantId);
    expect(send).toHaveBeenCalledTimes(1);
    const [sent] = await db.select().from(sapOutbox).where(eq(sapOutbox.id, rows[0]!.id));
    expect(sent).toMatchObject({ status: 'STAGED', sapDocNumber: null, postedAt: null });
  });

  it('Log Sistem menghitung dokumen yang gagal, tertahan, atau sedang dicoba ulang', async () => {
    const id = (await db.insert(sapOutbox).values({ plantId, sourceTable: 'UJI', sourceId: receiptId, docType: 'UJI',
      idempotencyKey: `UJI-${stamp}`, payload: {}, occurredAt: new Date() }).$returningId())[0]!.id;
    try {
      const awal = (await collector.unsent()).total;
      for (const [status, lastError, tambah] of [
        ['PENDING', null, 0], ['PENDING', 'Koneksi ke SAP gagal', 1], ['HELD', 'Validasi SAP: PO', 1],
        ['HELD', 'Ditahan manual: cek dulu', 0], ['FAILED', 'Ditolak SAP', 1], ['STAGED', null, 0], ['SKIPPED', 'Batal', 0],
      ] as const) {
        await db.update(sapOutbox).set({ status, lastError }).where(eq(sapOutbox.id, id));
        const hasil = await collector.unsent();
        expect([status, lastError, hasil.total - awal]).toEqual([status, lastError, tambah]);
        if (tambah) expect(hasil.contoh[0]).toEqual({ dokumen: `UJI-${stamp}`, alasan: lastError });
      }
    } finally { await db.delete(sapOutbox).where(eq(sapOutbox.id, id)); }
  });

  it('hasil SAP dibaca dari staging: ditolak jadi Gagal, diproses ulang jadi Terposting, pembatalan tetap terkunci', async () => {
    const [row] = await db.select().from(sapOutbox).where(and(eq(sapOutbox.plantId, plantId), eq(sapOutbox.docType, 'GR')));
    const results = new Map<string, StagingGrRow>();
    const readGrResults = vi.fn(async () => results);
    const writer = new SapWriterService(db, { mode: 'mssql', enabled: true, send: vi.fn(), readGrResults });
    const status = async () => (await db.select().from(sapOutbox).where(eq(sapOutbox.id, row!.id)))[0];

    await writer.syncGrResults();
    expect(readGrResults).toHaveBeenCalledWith(expect.arrayContaining([row!.idempotencyKey]));
    expect(await status()).toMatchObject({ status: 'STAGED', sapDocNumber: null });

    results.set(row!.idempotencyKey, { errorFlag: 'E', errorMessage: 'PO sudah tutup', docNumber: '', docYear: '' });
    await writer.syncGrResults();
    expect(await status()).toMatchObject({ status: 'FAILED', lastError: 'Ditolak SAP: PO sudah tutup', sapDocNumber: null });

    results.set(row!.idempotencyKey, { errorFlag: 'S', errorMessage: 'Success Create 5001087223', docNumber: '5001087223', docYear: '2026' });
    await writer.syncGrResults();
    expect(await status()).toMatchObject({ status: 'POSTED', sapDocNumber: '5001087223/2026', lastError: null });
    expect((await status())?.postedAt).toBeInstanceOf(Date);

    // Pembalik GR belum bisa ditulis ke staging, jadi receipt dengan GR terposting tidak boleh batal.
    const before = process.env.SAP_GATEWAY;
    process.env.SAP_GATEWAY = 'mssql';
    try {
      await expect(receiving.cancel(receiptId, 'Salah hitung', { userId, plantId, role: 'admin' })).rejects.toThrow('tidak bisa dibatalkan');
    } finally {
      if (before === undefined) delete process.env.SAP_GATEWAY; else process.env.SAP_GATEWAY = before;
    }
    expect((await db.select().from(receiptHeaders).where(eq(receiptHeaders.id, receiptId)))[0]?.status).toBe('CLOSED');
  });

  it('kesalahan mapping GR ditahan tanpa menghabiskan percobaan teknis', async () => {
    const [row] = await db.select().from(sapOutbox).where(eq(sapOutbox.plantId, plantId));
    await db.update(sapOutbox).set({ status: 'PENDING', attempts: 0 }).where(eq(sapOutbox.id, row!.id));
    const writer = new SapWriterService(db, { mode: 'mssql', enabled: true,
      send: async () => { throw new StagingGrValidationError('Item PO tidak cocok'); } });
    await writer.flush([row!.id], plantId);
    const [held] = await db.select().from(sapOutbox).where(eq(sapOutbox.id, row!.id));
    expect(held).toMatchObject({ status: 'HELD', attempts: 0, nextAttemptAt: null, lastError: 'Item PO tidak cocok' });
  });
});
