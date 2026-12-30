import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { and, auditLogs, closeDb, eq, getDb, holidays, inArray, users } from '@ares/db';
import { MasterService } from './master.service';

const db = getDb();
const service = new MasterService(db);
// Tahun jauh supaya tidak menyentuh kalender dan cutoff yang dipakai di dev.
const DATES = ['2091-01-01', '2091-03-15', '2091-12-31'];
let actor: { userId: number; role: string };

const rows = () => db.select().from(holidays).where(inArray(holidays.date, DATES)).orderBy(holidays.date);
const clean = async () => {
  const ids = (await rows()).map((row) => String(row.id));
  if (ids.length) await db.delete(auditLogs).where(and(eq(auditLogs.entity, 'holidays'), inArray(auditLogs.entityId, ids)));
  await db.delete(holidays).where(inArray(holidays.date, DATES));
};

beforeAll(async () => {
  const [user] = await db.select({ id: users.id }).from(users).limit(1);
  if (!user) throw new Error('Jalankan `pnpm db:seed` dulu');
  actor = { userId: user.id, role: 'admin' };
  await clean();
});
afterAll(async () => {
  await clean();
  await closeDb();
});

describe('MasterService.saveHolidays (F-05)', () => {
  const items = [{ date: DATES[0]!, name: 'Tahun Baru Masehi' }, { date: DATES[2]!, name: 'Cuti Bersama' }];

  it('menyimpan sekaligus dan tidak menggandakan saat dikirim ulang', async () => {
    expect(await service.saveHolidays({ items }, actor)).toEqual({ created: 2, updated: 0, unchanged: 0 });
    expect(await service.saveHolidays({ items }, actor)).toEqual({ created: 0, updated: 0, unchanged: 2 });
    const saved = await rows();
    expect(saved.map((row) => [row.date, row.name, row.isActive])).toEqual([
      [DATES[0], 'Tahun Baru Masehi', true], [DATES[2], 'Cuti Bersama', true],
    ]);
    const logs = await db.select().from(auditLogs)
      .where(and(eq(auditLogs.entity, 'holidays'), inArray(auditLogs.entityId, saved.map((row) => String(row.id)))));
    expect(logs.map((log) => log.action)).toEqual(['CREATE', 'CREATE']);
  });

  it('mengubah nama dan mengaktifkan lagi tanggal yang sudah ada', async () => {
    await db.update(holidays).set({ isActive: false }).where(eq(holidays.date, DATES[2]!));
    const changed = [{ date: DATES[0]!, name: 'Tahun Baru' }, { date: DATES[1]!, name: 'Ganti Hari' }, items[1]!];
    expect(await service.saveHolidays({ items: changed }, actor)).toEqual({ created: 1, updated: 2, unchanged: 0 });
    expect((await rows()).map((row) => [row.name, row.isActive])).toEqual([['Tahun Baru', true], ['Ganti Hari', true], ['Cuti Bersama', true]]);
  });

  it('menolak isian salah dan peran tanpa hak tanpa menyimpan sebagian', async () => {
    const before = await rows();
    for (const bad of [[], [{ date: '2091-02-30', name: 'x' }], [{ date: DATES[0], name: ' ' }], [items[0], items[0]], [{ date: DATES[0], name: 'Lain' }, { date: 'x', name: 'y' }]])
      await expect(service.saveHolidays({ items: bad }, actor)).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.saveHolidays({ items }, { ...actor, role: 'supplier' })).rejects.toBeInstanceOf(ForbiddenException);
    expect(await rows()).toEqual(before);
  });
});
