import { resolve } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { closeDb } from '@ares/db';

vi.mock('../../../web/node_modules/server-only/index.js', () => ({}));
vi.mock('../../../web/src/lib/api.ts', () => ({ apiFetch: vi.fn().mockResolvedValue([
  { value: 'SAP:LIVE-ONLY', code: 'LIVE-ONLY', name: 'Supplier baru staging', label: 'LIVE-ONLY — Supplier baru staging' },
]) }));

afterAll(closeDb);

describe('pilihan supplier laporan performa', () => {
  it('supplier staging tanpa riwayat bisa dipilih dan menghasilkan laporan kosong, bukan seluruh supplier', async () => {
    const queries = await import(resolve(__dirname, '../../../web/src/lib/supplier-performance.ts'));
    const options = await queries.getPerformanceSuppliers(1);
    expect(options).toContainEqual({ id: 'SAP:LIVE-ONLY', code: 'LIVE-ONLY', name: 'Supplier baru staging', localId: -1 });
    const vendorId = queries.performanceSupplierId(options, 'SAP:LIVE-ONLY');
    expect(vendorId).toBe(-1);
    const report = await queries.getSupplierPerformance(1, { vendorId, from: '2026-11-01', to: '2026-11-30', asOf: new Date('2026-12-01T00:00:00Z'), toleranceMinutes: 0 });
    expect(report.orders).toEqual([]);
    expect(report.total.orders).toBe(0);
    expect(queries.performanceSupplierId(options, '')).toBeUndefined();
    expect(() => queries.performanceSupplierId(options, 'SAP:NOT-IN-SOURCE')).toThrow('Pilih supplier');
  });
});
