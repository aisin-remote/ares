import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UnauthorizedException, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { closeDb, eq, getDb, plants, roles, users } from '@ares/db';
import { JwtAuthGuard } from './jwt-auth.guard';

const db = getDb();
const stamp = Date.now().toString().slice(-10);
const npk = `PWD-${stamp}`;
const jwt = new JwtService({ secret: 'test-guard-secret-with-at-least-32-characters' });
const guard = new JwtAuthGuard(jwt, new Reflector(), db);
let userId: number;

const context = (token: string) => {
  const req = { headers: { authorization: `Bearer ${token}` } };
  return { getHandler: () => context, getClass: () => JwtAuthGuard,
    switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
};
const token = (iat: number) => jwt.signAsync({ kind: 'user', sub: userId, npk, iat });

beforeAll(async () => {
  const [plant] = await db.select({ id: plants.id }).from(plants).limit(1);
  const [role] = await db.select({ id: roles.id }).from(roles).where(eq(roles.name, 'ppic')).limit(1);
  if (!plant || !role) throw new Error('Jalankan `pnpm db:seed` dulu');
  userId = (await db.insert(users).values({ npk, name: 'Uji ganti password', passwordHash: 'x',
    roleId: role.id, plantId: plant.id, isActive: true, passwordChangedAt: new Date(Date.now() - 7200_000) }).$returningId())[0]!.id;
});

afterAll(async () => {
  await db.delete(users).where(eq(users.id, userId));
  await closeDb();
});

describe('sesi setelah password diganti', () => {
  it('menolak sesi lama dan menerima sesi yang terbit sesudahnya', async () => {
    const now = Math.floor(Date.now() / 1000);
    const lama = await token(now - 3600);
    await expect(guard.canActivate(context(lama))).resolves.toBe(true);

    // Waktu ganti password dibulatkan ke atas oleh MySQL; sesi baru di detik yang sama tetap sah.
    await db.update(users).set({ passwordChangedAt: new Date((now + 0.6) * 1000) }).where(eq(users.id, userId));
    await expect(guard.canActivate(context(lama))).rejects.toThrow(UnauthorizedException);
    await expect(guard.canActivate(context(await token(now)))).resolves.toBe(true);
  });
});
