import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import {
  authChallenges,
  closeDb,
  eq,
  getDb,
  plants,
  roles,
  users,
  vendors,
} from '@ares/db';
import { AuthService } from './auth.service';
import type { LoginAttemptLimit } from './login-attempt-limit';
vi.mock('./captcha', () => ({ verifyRecaptcha: vi.fn().mockResolvedValue(undefined) }));
import { verifyRecaptcha } from './captcha';
import type { QueueService } from '../queue/queue.service';

const db = getDb();
const stamp = Date.now().toString().slice(-10);
const email = `otp-${stamp}@supplier-login.test`;
const peerEmail = `otp-peer-${stamp}@supplier-login.test`;
const password = 'Password-supplier-aman-2026';
const queued: Array<{ jobName: string; payload: Record<string, unknown> }> = [];
const queue = {
  add: async (_queue: string, jobName: string, payload: Record<string, unknown>) => {
    queued.push({ jobName, payload });
    return 'test-job';
  },
} as unknown as QueueService;
let mfaPayload: Record<string, unknown> | undefined;
/** Captcha baru tiap panggilan; token sekali pakai, jadi jti harus berbeda. */
let captchaSeq = 0;
const captchaLogin = () => {
  captchaSeq += 1;
  return { captchaToken: `test-captcha-${captchaSeq}` };
};
const jwt = {
  signAsync: async (payload: Record<string, unknown>) => {
    if (payload.kind === 'mfa') {
      mfaPayload = payload;
      return 'test-mfa-token';
    }
    return 'test-access-token';
  },
  verifyAsync: async (token: string) => {
    if (token !== 'test-mfa-token' || !mfaPayload) throw new Error('token salah');
    return mfaPayload;
  },
};
const enforceLoginAttempts = vi.fn().mockResolvedValue(undefined);
const service = new AuthService(db, jwt as never, queue, {
  enforce: enforceLoginAttempts,
} as unknown as LoginAttemptLimit);

let vendorId: number;
let userId: number;
let peerUserId: number;
const originalNodeEnv = process.env.NODE_ENV;
const originalDemoOtpAutofill = process.env.DEMO_OTP_AUTOFILL;

beforeAll(async () => {
  process.env.JWT_SECRET ||= 'test-email-otp-secret-with-at-least-32-characters';
  process.env.NODE_ENV = 'test';
  process.env.DEMO_OTP_AUTOFILL = 'true';
  const [plant] = await db.select({ id: plants.id }).from(plants).limit(1);
  const [supplierRole] = await db
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.name, 'supplier'))
    .limit(1);
  if (!plant || !supplierRole) throw new Error('Jalankan `pnpm db:seed` dulu');

  vendorId = (
    await db
      .insert(vendors)
      .values({
        sapVendorNo: `OTP${stamp}`,
        plantId: plant.id,
        name: 'Supplier OTP Test',
        email,
        isActive: true,
      })
      .$returningId()
  )[0]!.id;
  userId = (
    await db
      .insert(users)
      .values({
        npk: `SUP-OTP-${stamp}`,
        name: 'Operator OTP Test',
        email,
        passwordHash: await bcrypt.hash(password, 10),
        roleId: supplierRole.id,
        plantId: plant.id,
        vendorId,
        isActive: true,
      })
      .$returningId()
  )[0]!.id;
  peerUserId = (await db.insert(users).values({
    npk: `SUP-PEER-${stamp}`, name: 'Operator lain di supplier yang sama', email: peerEmail,
    passwordHash: await bcrypt.hash(password, 10), roleId: supplierRole.id,
    plantId: plant.id, vendorId, isActive: true,
  }).$returningId())[0]!.id;
});

afterAll(async () => {
  await db.delete(authChallenges).where(eq(authChallenges.email, email));
  await db.delete(authChallenges).where(eq(authChallenges.email, peerEmail));
  await db.delete(users).where(eq(users.id, userId));
  await db.delete(users).where(eq(users.id, peerUserId));
  await db.delete(vendors).where(eq(vendors.id, vendorId));
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
  if (originalDemoOtpAutofill === undefined) delete process.env.DEMO_OTP_AUTOFILL;
  else process.env.DEMO_OTP_AUTOFILL = originalDemoOtpAutofill;
  await closeDb();
});

beforeEach(async () => {
  queued.length = 0;
  enforceLoginAttempts.mockClear();
  await db.update(users).set({ otpEnabled: true }).where(eq(users.id, userId));
  await db.delete(authChallenges).where(eq(authChallenges.email, email));
  await db.delete(authChallenges).where(eq(authChallenges.email, peerEmail));
});

describe('login supplier dengan OTP email', () => {
  it('akun dengan OTP nonaktif masuk tanpa membuat atau mengirim OTP', async () => {
    await db.update(users).set({ otpEnabled: false }).where(eq(users.id, userId));
    const before = queued.length;
    const result = await service.login({ npk: email, password, ...captchaLogin() });
    expect(result).toMatchObject({ accessToken: 'test-access-token', user: { vendorId } });
    expect(enforceLoginAttempts.mock.calls).toEqual([[userId, 'check'], [userId, 'reset']]);
    expect(queued.length).toBe(before);
    expect(await db.select().from(authChallenges).where(eq(authChallenges.email, email))).toHaveLength(0);
  });

  it('akun lain di supplier yang sama tetap memakai OTP dan pengaktifan kembali langsung berlaku', async () => {
    await db.update(users).set({ otpEnabled: false }).where(eq(users.id, userId));
    expect(await service.login({ npk: peerEmail, password, ...captchaLogin() })).toMatchObject({ mfaRequired: true });
    expect(queued).toHaveLength(1);
    await db.update(users).set({ otpEnabled: true }).where(eq(users.id, userId));
    expect(await service.login({ npk: email, password, ...captchaLogin() })).toMatchObject({ mfaRequired: true });
    expect(queued).toHaveLength(2);
  });

  it('OTP nonaktif tetap memeriksa captcha, password, email login, dan status akun', async () => {
    await db.update(users).set({ otpEnabled: false }).where(eq(users.id, userId));
    const before = queued.length;
    try {
      vi.mocked(verifyRecaptcha).mockRejectedValueOnce(new UnauthorizedException('Captcha ditolak'));
      await expect(service.login({ npk: email, password, ...captchaLogin() })).rejects.toThrow('Captcha ditolak');
      await expect(service.login({ npk: email, password: 'wrong-password', ...captchaLogin() })).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(service.login({ npk: `SUP-OTP-${stamp}`, password, ...captchaLogin() })).rejects.toBeInstanceOf(UnauthorizedException);
      await db.update(users).set({ isActive: false }).where(eq(users.id, userId));
      await expect(service.login({ npk: email, password, ...captchaLogin() })).rejects.toBeInstanceOf(UnauthorizedException);
      expect(queued.length).toBe(before);
      expect(enforceLoginAttempts.mock.calls).toEqual([
        [userId, 'check'], [userId, 'fail'],
        [userId, 'check'], [userId, 'fail'],
        [userId, 'check'], [userId, 'fail'],
      ]);
    } finally {
      await db.update(users).set({ isActive: true }).where(eq(users.id, userId));
    }
  });

  it('password kedaluwarsa tetap harus diganti ketika OTP nonaktif', async () => {
    await db.update(users).set({ otpEnabled: false }).where(eq(users.id, userId));
    const before = queued.length;
    const [user] = await db.select({ changedAt: users.passwordChangedAt }).from(users).where(eq(users.id, userId));
    try {
      await db.update(users).set({ passwordChangedAt: new Date(Date.now() - 91 * 24 * 3600_000) }).where(eq(users.id, userId));
      expect(await service.login({ npk: email, password, ...captchaLogin() })).toMatchObject({ passwordChangeRequired: true });
      expect(queued.length).toBe(before);
    } finally {
      await db.update(users).set({ passwordChangedAt: user!.changedAt }).where(eq(users.id, userId));
    }
  });

  it('mengirim OTP setelah password benar, membatasi percobaan, dan memakai kode sekali', async () => {
    const firstStep = await service.login({ npk: email, password, ...captchaLogin() }, '127.0.0.1');
    expect(firstStep).toMatchObject({
      mfaRequired: true,
      mfaToken: 'test-mfa-token',
      emailHint: expect.stringContaining('@supplier-login.test'),
    });

    const otpJob = queued.find((job) => job.jobName === 'send-login-otp');
    const code = String(otpJob?.payload.code ?? '');
    expect(code).toMatch(/^\d{6}$/);
    expect('demoOtpCode' in firstStep ? firstStep.demoOtpCode : undefined).toBe(code);
    const challengeId = String(mfaPayload?.challengeId ?? '');
    const [stored] = await db
      .select({ codeHash: authChallenges.codeHash })
      .from(authChallenges)
      .where(eq(authChallenges.id, challengeId));
    expect(stored?.codeHash).not.toContain(code);

    const wrongCode = code === '000000' ? '000001' : '000000';
    await expect(
      service.loginOtp({ mfaToken: 'test-mfa-token', otpCode: wrongCode }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    const [afterWrongCode] = await db
      .select({ attempts: authChallenges.attempts })
      .from(authChallenges)
      .where(eq(authChallenges.id, challengeId));
    expect(afterWrongCode?.attempts).toBe(1);

    const loggedIn = await service.loginOtp({ mfaToken: 'test-mfa-token', otpCode: code });
    // Akun uji baru dibuat, jadi passwordnya belum kedaluwarsa: sesi langsung terbit.
    expect(loggedIn).toMatchObject({
      accessToken: 'test-access-token',
      user: { vendorId },
    });
    await expect(
      service.loginOtp({ mfaToken: 'test-mfa-token', otpCode: code }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('tidak pernah membocorkan OTP pada production meskipun flag demo aktif', async () => {
    process.env.NODE_ENV = 'production';
    try {
      const firstStep = await service.login({ npk: email, password, ...captchaLogin() }, '127.0.0.1');
      expect('demoOtpCode' in firstStep ? firstStep.demoOtpCode : undefined).toBeUndefined();
    } finally {
      process.env.NODE_ENV = 'test';
    }
  });
});
