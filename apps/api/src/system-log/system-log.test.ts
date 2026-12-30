import 'reflect-metadata';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConflictException, BadRequestException, type ArgumentsHost } from '@nestjs/common';
import { EventEmitter } from 'node:events';
import type { Worker } from 'bullmq';
import { closeDb, eq, getDb, inArray, like, or, sql, systemLogs, users, type Database } from '@ares/db';
import { logProcess } from '@ares/domain';
import { AllExceptionsFilter } from '../common/all-exceptions.filter';
import { JOBS } from '../queue/queue.constants';
import { SystemLogger, purgeSystemLogs, recordJobResult, recordSystemLog, resolveSystemLogs, watchWorker } from './system-log';

const SOURCE = 'TEST-SYSTEM-LOG';
/** ID dokumen yang tidak mungkin dipakai data asli; hanya untuk mengelompokkan baris test. */
const DOKUMEN = 4_000_000_001;
let db: Database;
let userId: number;

const milikTest = () => or(like(systemLogs.source, `${SOURCE}%`), like(systemLogs.path, `%${SOURCE}%`), eq(systemLogs.entityId, String(DOKUMEN)));
const rows = () => db.select().from(systemLogs).where(milikTest()).orderBy(systemLogs.id);
/** Filter dan logger menyimpan tanpa ditunggu, supaya tidak menahan respons. */
const tunggu = (jumlah: number) => vi.waitFor(async () => {
  const hasil = await rows();
  expect(hasil).toHaveLength(jumlah);
  return hasil;
}, { timeout: 5000 });

beforeAll(async () => {
  db = getDb();
  await db.delete(systemLogs).where(milikTest());
  userId = (await db.select({ id: users.id }).from(users).limit(1))[0]!.id;
});
afterEach(async () => { await db.delete(systemLogs).where(milikTest()); });
afterAll(async () => { await closeDb(); });

describe('Log Sistem (F-55)', () => {
  it('menggabungkan error yang sama, lalu membuat baris baru setelah ditandai selesai', async () => {
    for (const jumlah of [1, 2, 3])
      await recordSystemLog(db, { level: 'ERROR', source: SOURCE, error: new Error(`${jumlah} data gagal, password=rahasia1`) });
    const [satu, ...lain] = await rows();
    expect(lain).toHaveLength(0);
    expect(satu).toMatchObject({ hits: 3, message: '3 data gagal, password=***', resolvedAt: null });

    expect(await resolveSystemLogs(db, [satu!.id], userId)).toBe(1);
    expect(await resolveSystemLogs(db, [satu!.id], userId)).toBe(0);
    await recordSystemLog(db, { level: 'ERROR', source: SOURCE, error: new Error('4 data gagal, password=x') });
    const dua = await rows();
    expect(dua.map((row) => [row.hits, row.resolvedById])).toEqual([[3, userId], [1, null]]);
  });

  it('error job pulih sendiri saat job yang sama berhasil, tanpa menyentuh dokumen lain', async () => {
    const job = { name: JOBS.SEND_NOTIFICATION, data: { picklistId: DOKUMEN, code: '123456' } };
    await recordSystemLog(db, { level: 'ERROR', source: job.name, entity: 'TT_PICKLIST_H', entityId: DOKUMEN, error: new Error('ETIMEDOUT') });
    await recordSystemLog(db, { level: 'ERROR', source: SOURCE, entity: 'TT_PICKLIST_H', entityId: DOKUMEN, error: new Error('lain') });

    // Selesai tapi bermasalah: masalah barunya terbuka, error sebelumnya ditutup.
    await recordJobResult(db, job, { recipients: 0, sent: false, problem: 'Supplier belum punya akun aktif dengan email' });
    let hasil = await rows();
    expect(hasil.map((row) => [row.message, row.resolvedAt !== null])).toEqual([
      ['ETIMEDOUT', true], ['lain', false], ['Supplier belum punya akun aktif dengan email', false]]);

    await recordJobResult(db, job, { recipients: 2, sent: true });
    hasil = await rows();
    expect(hasil.filter((row) => row.level === 'ERROR').map((row) => row.resolvedAt !== null)).toEqual([true, false, true]);
    expect(hasil.at(-1)).toMatchObject({ level: 'INFO', message: 'Email terkirim ke 2 alamat', openKey: null });
    expect(JSON.stringify(hasil)).not.toContain('123456');
  });

  it('worker yang dipantau mencatat gagal lalu pulih, tanpa isi job yang rahasia', async () => {
    const worker = new EventEmitter() as unknown as Worker;
    watchWorker(worker, db);
    const job = { name: JOBS.SEND_NOTIFICATION, data: { picklistId: DOKUMEN, userId, code: '654321', email: 'budi@contoh.id' } };
    worker.emit('failed', job as never, new Error('connect ETIMEDOUT'), 'active');
    expect((await tunggu(1))[0]).toMatchObject({ level: 'ERROR', source: job.name, entityId: String(DOKUMEN), userId, resolvedAt: null });
    worker.emit('completed', job as never, { recipients: 1, sent: true }, 'active');
    await tunggu(2);
    await vi.waitFor(async () => expect((await rows())[0]!.resolvedAt).not.toBeNull());
    expect(JSON.stringify(await rows())).not.toMatch(/654321|budi/);
  });

  it('API mencatat error dan penolakan, tetapi tidak salah isi form', async () => {
    const json = vi.fn();
    const filter = new AllExceptionsFilter(db);
    const kirim = (error: unknown) => filter.catch(error, { switchToHttp: () => ({
      getResponse: () => ({ status: () => ({ json }), setHeader: vi.fn() }),
      getRequest: () => ({ method: 'POST', url: `/${SOURCE}/77?token=abc`, route: { path: `/${SOURCE}/:id` }, principal: { kind: 'user', sub: userId } }),
    }) } as unknown as ArgumentsHost);

    kirim(new BadRequestException('Qty wajib diisi'));
    kirim(new ConflictException('PO sudah habis'));
    kirim(new Error('Failed query: select * from TM_USER\nparams: rahasia', { cause: new Error('Unknown column') }));
    const hasil = await tunggu(2);
    expect(hasil.map((row) => [row.level, row.message]).sort()).toEqual([['ERROR', 'Unknown column'], ['WARN', 'PO sudah habis']]);
    expect(hasil.every((row) => row.path === `POST /${SOURCE}/:id` && row.userId === userId)).toBe(true);
    expect(JSON.stringify(hasil)).not.toMatch(/rahasia|token=abc/);
    expect(json).toHaveBeenLastCalledWith({ statusCode: 500, error: 'InternalServerError', message: 'Terjadi kesalahan, coba lagi' });
  });

  it('logger.error di service ikut tersimpan beserta sebabnya', async () => {
    const logger = new SystemLogger(db);
    logger.error('Antrean mati', new Error('connect ECONNREFUSED'), SOURCE);
    expect((await tunggu(1))[0]).toMatchObject({ level: 'ERROR', source: SOURCE, message: 'Antrean mati: connect ECONNREFUSED' });
  });

  it('gagal menyimpan tidak pernah melempar error', async () => {
    const mati = { insert: () => { throw new Error('database mati'); } } as unknown as Database;
    await expect(recordSystemLog(mati, { level: 'ERROR', source: SOURCE, error: new Error('x') })).resolves.toBeUndefined();
    await expect(recordJobResult(mati, { name: 'send-reminder', data: {} }, { processed: 1 })).resolves.toBeUndefined();
  });

  it('menghapus hanya log yang lewat 90 hari', async () => {
    await recordSystemLog(db, { level: 'INFO', source: `${SOURCE}-LAMA`, message: 'lama' });
    await recordSystemLog(db, { level: 'INFO', source: `${SOURCE}-BARU`, message: 'baru' });
    await db.update(systemLogs).set({ lastAt: sql`now() - interval 91 day` }).where(inArray(systemLogs.source, [`${SOURCE}-LAMA`]));
    expect((await purgeSystemLogs(db)).deleted).toBeGreaterThanOrEqual(1);
    expect((await rows()).map((row) => row.message)).toEqual(['baru']);
  });

  it('semua job punya nama yang bisa dibaca admin', () => {
    expect(Object.values(JOBS).filter((job) => logProcess(job).label === 'Sistem ARES')).toEqual([]);
  });
});
