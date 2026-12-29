import 'reflect-metadata';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { sapVbRunSchema } from '@ares/contracts';
import { SapVbController } from './sap-vb.controller';
import { readVbOutput, SapVbService, type VbOutput } from './sap-vb.service';

const output = (doc: string, code = 0): VbOutput => ({ code, timedOut: false, stdout:
  `DB Connected\r\nKoneksi ke SAP berhasil!\r\nMATERIALDOCUMENT: \r\nSAP return messages: 0\r\nMATERIALDOCUMENT: ${doc}\r\nSAP return messages: 0\r\n` });

function fixture(pending: Array<{ pds: string; seq: number }>) {
  const audits: unknown[] = [];
  const query = vi.fn().mockResolvedValue({ recordset: pending.map((row) => ({ ...row, supplier: 'S', parts: 2, qty: 360 })) });
  const staging = { connect: vi.fn().mockResolvedValue({ request: () => ({ query }) }) };
  const queue = { add: vi.fn().mockResolvedValue('7') };
  const db = { transaction: (fn: (tx: unknown) => unknown) => fn({ insert: () => ({ values: async (row: unknown) => { audits.push(row); } }) }) };
  const service = new SapVbService(staging as never, queue as never, db as never);
  const exec = vi.spyOn(service, 'exec');
  return { service, exec, queue, staging, audits };
}

afterEach(() => { vi.unstubAllEnvs(); });

describe('hasil program VB', () => {
  it('nomor SAP diambil dari panggilan terakhir', () => {
    expect(readVbOutput(output('5001084412'))).toEqual({ sapDocNumber: '5001084412', error: null });
  });
  it('selesai tanpa nomor, ditolak SAP, terlalu lama, dan program tidak ada dianggap belum berhasil', () => {
    expect(readVbOutput(output('')).error).toContain('tidak memberi nomor');
    expect(readVbOutput({ code: 2, timedOut: false, stdout: 'MATERIALDOCUMENT: 5001\r\nE M7 021: PO quantity exceeded\r\n' }))
      .toEqual({ sapDocNumber: null, error: 'E M7 021: PO quantity exceeded' });
    expect(readVbOutput({ code: null, timedOut: true, stdout: '' }).error).toContain('2 menit');
    expect(readVbOutput({ code: null, timedOut: false, stdout: '' }).error).toContain('SAP_VB_EXE');
  });
});

describe('menjalankan VB', () => {
  it('hanya memproses dokumen yang diminta dan masih menunggu, lalu mencatatnya', async () => {
    const { service, exec, audits } = fixture([{ pds: 'D1', seq: 1 }, { pds: 'D3', seq: 1 }]);
    exec.mockResolvedValue(output('5001'));
    const result = await service.run([{ pds: 'D1', seq: 1 }, { pds: 'D2', seq: 1 }], 42);
    expect(exec.mock.calls).toEqual([['D1', 1]]);
    expect(result[0]).toEqual({ pds: 'D1', sapDocNumber: '5001', error: null });
    expect(result[1]!.error).toContain('Tidak dikirim');
    expect(audits).toMatchObject([{ entity: 'SAP_VB', entityId: 'D1', action: 'RUN_VB', userId: 42 }]);
  });

  it('berhenti di kegagalan pertama', async () => {
    const { service, exec } = fixture([{ pds: 'D1', seq: 1 }, { pds: 'D2', seq: 1 }]);
    exec.mockResolvedValue(output(''));
    expect(await service.run([{ pds: 'D1', seq: 1 }, { pds: 'D2', seq: 1 }], 42)).toHaveLength(1);
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('tanpa SAP_VB_EXE fitur mati; job tidak pernah diulang otomatis', async () => {
    vi.stubEnv('SAP_VB_EXE', '');
    const { service, queue, staging } = fixture([]);
    expect(await service.status()).toEqual({ enabled: false, pending: [], error: null });
    expect(staging.connect).not.toHaveBeenCalled();
    await expect(service.enqueue([{ pds: 'D1', seq: 1 }], 42)).rejects.toBeInstanceOf(ConflictException);
    vi.stubEnv('SAP_VB_EXE', 'C:/vb/VB.exe');
    await service.enqueue([{ pds: 'D1', seq: 1 }], 42);
    expect(queue.add).toHaveBeenCalledWith('sap', 'sap-run-vb', { docs: [{ pds: 'D1', seq: 1 }], userId: 42 }, { attempts: 1 });
  });

  it('hanya Admin, dan nomor dokumen divalidasi', () => {
    const vb = { status: vi.fn(), enqueue: vi.fn(), job: vi.fn() };
    const controller = new SapVbController(vb as never);
    const req = { principal: { kind: 'user', sub: 1, role: 'ppic', plantId: 1 } } as unknown as Request;
    expect(() => controller.status(req)).toThrow(ForbiddenException);
    expect(() => controller.run({ docs: [{ pds: 'D1', seq: 1 }] }, req)).toThrow(ForbiddenException);
    expect(() => controller.job('1', req)).toThrow(ForbiddenException);
    expect(sapVbRunSchema.safeParse({ docs: [{ pds: 'D1 & calc', seq: 1 }] }).success).toBe(false);
    expect(sapVbRunSchema.safeParse({ docs: [] }).success).toBe(false);
  });
});
