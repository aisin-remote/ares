import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { SapPoGateway } from './sap-po.gateway';
import type { StagingDbService } from './staging-db.service';

function fixture(rows: unknown[] = []) {
  const request = { input: vi.fn().mockReturnThis(), query: vi.fn().mockResolvedValue({ recordset: rows }) };
  const connect = vi.fn().mockResolvedValue({ request: () => request });
  return { gateway: new SapPoGateway({ connect } as unknown as StagingDbService), request, connect };
}

describe('pembacaan PO dengan cutoff staging', () => {
  it.each([
    ['2026-12', '20261124', '20261224'],
    ['2027-01', '20261224', '20270124'],
  ])('periode %s memakai satu snapshot dari %s inklusif sampai %s eksklusif', async (month, from, to) => {
    const { gateway, request } = fixture();
    await gateway.readPeriod(month);
    expect(request.input.mock.calls.map(([key, , value]) => [key, value])).toEqual([['from', from], ['to', to]]);
    expect(request.query).toHaveBeenCalledTimes(1);
    const query = request.query.mock.calls[0]![0] as string;
    expect(query).toContain('h.CHR_CREATE_DATE2 AS createdDate');
    expect(query).toContain('h.CHR_CREATE_DATE2)) >= @from');
    expect(query).toContain('h.CHR_CREATE_DATE2)) < @to');
    expect(query).not.toMatch(/h\.CHR_CREATE_DATE\b/);
  });
  it('menolak bulan tidak valid sebelum koneksi dan snapshot terpotong sebelum diterapkan', async () => {
    const { gateway, connect } = fixture(Array(10001).fill({}));
    await expect(gateway.readPeriod('2026-13')).rejects.toThrow('Bulan PO tidak valid');
    expect(connect).not.toHaveBeenCalled();
    await expect(gateway.readPeriod('2026-12')).rejects.toThrow('sinkronisasi belum diterapkan');
  });
});
