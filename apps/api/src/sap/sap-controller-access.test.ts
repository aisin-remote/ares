import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import type { Request } from 'express';
import { SapController } from './sap.controller';

function fixture() {
  const outbox = {
    summary: vi.fn().mockResolvedValue({ pending: 2 }), list: vi.fn().mockReturnValue({ data: [] }),
    collect: vi.fn().mockResolvedValue({ dikumpulkan: 1 }), releaseHeld: vi.fn().mockResolvedValue({ dilepas: 0 }),
    retry: vi.fn().mockResolvedValue({ diulang: 1 }), hold: vi.fn().mockReturnValue({ ditahan: 1 }),
  };
  const queue = { add: vi.fn().mockResolvedValue('job') };
  const controller = new SapController(outbox as never, { aktif: true, mode: 'mssql' } as never,
    queue as never, {} as never, {} as never, {} as never, {} as never);
  return { controller, outbox, queue };
}
const request = (role: string, plantId: number | null = 1) => ({
  principal: { kind: 'user', sub: 42, npk: 'TEST', role, plantId, vendorId: null },
}) as Request;

describe('Status Pengiriman SAP khusus Admin', () => {
  it('menolak akses langsung seluruh endpoint outbox oleh peran selain Admin', async () => {
    const { controller, outbox, queue } = fixture();
    for (const role of ['ppic', 'warehouse', 'supplier', 'viewer']) {
      const req = request(role);
      await expect(controller.summary(req)).rejects.toBeInstanceOf(ForbiddenException);
      expect(() => controller.list(req)).toThrow(ForbiddenException);
      await expect(controller.collect(req)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(controller.retry({ ids: [1] }, req)).rejects.toBeInstanceOf(ForbiddenException);
      expect(() => controller.hold({ ids: [1] }, req)).toThrow(ForbiddenException);
    }
    for (const method of Object.values(outbox)) expect(method).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('Admin membaca dan menangani seluruh pabrik, termasuk akun tanpa plant', async () => {
    for (const plantId of [1, null]) {
      const { controller, outbox, queue } = fixture();
      const req = request('admin', plantId);
      await controller.summary(req);
      controller.list(req);
      await controller.collect(req);
      await controller.retry({ ids: [10] }, req);
      controller.hold({ ids: [11] }, req);
      expect(outbox.summary).toHaveBeenCalledWith(undefined);
      expect(outbox.list).toHaveBeenCalledWith(expect.any(Object), undefined);
      expect(outbox.collect).toHaveBeenCalledWith(undefined);
      expect(outbox.releaseHeld).toHaveBeenCalledWith(undefined);
      expect(outbox.retry).toHaveBeenCalledWith([10], 42, undefined);
      expect(outbox.hold).toHaveBeenCalledWith([11], 42, undefined);
      expect(queue.add).toHaveBeenCalledWith(expect.any(String), expect.any(String), { ids: [10], plantId: undefined });
    }
  });
});
