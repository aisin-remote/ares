import { describe, expect, it } from 'vitest';
import { matchesSearch, pageNumber, paginate, searchText } from './paging';

describe('paging tabel', () => {
  const rows = Array.from({ length: 51 }, (_, i) => i + 1);

  it('membagi baris per halaman, termasuk halaman terakhir yang tidak penuh', () => {
    expect(paginate(rows, 1).data).toEqual(rows.slice(0, 25));
    expect(paginate(rows, 3)).toEqual({ data: [51], meta: { page: 3, perPage: 25, total: 51, totalPages: 3 } });
  });

  it('halaman di luar jangkauan jatuh ke halaman terakhir; daftar kosong tetap satu halaman', () => {
    expect(paginate(rows, 99).meta.page).toBe(3);
    expect(paginate([], 5)).toEqual({ data: [], meta: { page: 1, perPage: 25, total: 0, totalPages: 1 } });
  });

  it('nomor halaman dan kata cari dari alamat tidak dipercaya begitu saja', () => {
    expect(['2', '2.9', '0', '-4', 'abc', undefined, ['1', '2'], '999999'].map(pageNumber)).toEqual([2, 2, 1, 1, 1, 1, 1, 10_000]);
    expect([searchText('  ab  '), searchText(['a', 'b']), searchText(undefined), searchText('abcdef', 3)]).toEqual(['ab', '', '', 'abc']);
  });

  it('pencarian tidak membedakan huruf besar dan aman untuk isian kosong', () => {
    expect(matchesSearch('hino', null, 'PT Hino Motors')).toBe(true);
    expect(matchesSearch('hino', null, undefined, 'AISIN')).toBe(false);
    expect(matchesSearch('', null)).toBe(true);
  });
});
