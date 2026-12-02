import { describe, expect, it } from 'vitest';
import { addMonths, normalizeSapPo, poPullTarget, samePoUnit, sapPoMonth, sapPoSourceRange, selectedSupplierPo, supplierPoSelectionKey, type SapPoRow } from './sap-po';

const row: SapPoRow = {
  poNo: '4100000002 ', vendorNo: '0000100231 ', createdDate: '20261022', status: '9 ',
  headerDeleted: '0 ', closed: ' ', error: ' ', item: 10, material: '00001234 ',
  quantity: '10.000 ', uom: 'PC ', plant: '700 ', lineDeleted: ' ',
};

describe('pemetaan PO bulanan staging SAP', () => {
  it('satu PO otomatis dipakai, beberapa PO wajib dipilih dan pilihan hilang tidak beralih diam-diam', () => {
    expect(selectedSupplierPo(['PO1', 'PO1'])).toBe('PO1');
    expect(selectedSupplierPo(['PO1', 'PO2'])).toBeNull();
    expect(selectedSupplierPo(['PO1', 'PO2'], 'PO2')).toBe('PO2');
    expect(selectedSupplierPo(['PO1'], 'PO2')).toBeNull();
    expect(selectedSupplierPo([])).toBeNull();
    expect(supplierPoSelectionKey('2026-12', 'B1000')).not.toBe(supplierPoSelectionKey('2027-01', 'B1000'));
    expect(supplierPoSelectionKey('2026-12', 'B1000')).not.toBe(supplierPoSelectionKey('2026-12', 'A10000'));
  });
  it('PO sebelum cutoff berlaku bulan yang sama, nol depan dan qty PO dipertahankan', () => {
    expect(normalizeSapPo(row)).toEqual({
      poNo: '4100000002', vendorNo: '0000100231', material: '00001234', item: '00010',
      orderedQty: 10, uom: 'PC', plant: '700', inactive: false,
      validFrom: '2026-10-01', validTo: '2026-10-31',
    });
    expect(normalizeSapPo({ ...row, createdDate: '20261205' })).toMatchObject({
      validFrom: '2026-12-01', validTo: '2026-12-31',
    });
  });
  it.each([
    ['20261023', '2026-10-01', '2026-10-31'],
    ['20261024', '2026-11-01', '2026-11-30'],
    ['20261123', '2026-11-01', '2026-11-30'],
    ['20261124', '2026-12-01', '2026-12-31'],
    ['20261223', '2026-12-01', '2026-12-31'],
    ['20261224', '2027-01-01', '2027-01-31'],
    ['20270101', '2027-01-01', '2027-01-31'],
    ['20280124', '2028-02-01', '2028-02-29'],
    ['20280229', '2028-03-01', '2028-03-31'],
  ])('cutoff tanggal %s menghasilkan periode %s sampai %s', (createdDate, validFrom, validTo) => {
    expect(normalizeSapPo({ ...row, createdDate })).toMatchObject({ validFrom, validTo });
  });
  it('rentang sumber memasukkan tanggal 24 sebelumnya dan 23 bulan terpilih, tanpa bocor ke periode lain', () => {
    for (const month of ['2026-12', '2027-01', '2028-03']) {
      const range = sapPoSourceRange(month);
      for (const date of [range.from, `${month.replace('-', '')}01`, `${month.replace('-', '')}23`]) {
        expect(normalizeSapPo({ ...row, createdDate: date }).validFrom).toBe(`${month}-01`);
        expect(date >= range.from && date < range.to).toBe(true);
      }
      expect(normalizeSapPo({ ...row, createdDate: range.to }).validFrom).toBe(`${addMonths(month, 1)}-01`);
      expect(`${addMonths(month, -1).replace('-', '')}23` < range.from).toBe(true);
    }
    expect(sapPoSourceRange('2027-01')).toEqual({ from: '20261224', to: '20270124' });
    expect(() => sapPoSourceRange('2026-13')).toThrow('Bulan PO tidak valid');
  });
  it('menolak format/tanggal dan qty ambigu tanpa menebak atau membulatkan', () => {
    for (const quantity of ['1,000', '-1', '10.500', '', 'Infinity', '2147483648']) {
      expect(() => normalizeSapPo({ ...row, quantity })).toThrow();
    }
    expect(() => normalizeSapPo({ ...row, createdDate: '20260230' })).toThrow();
    expect(() => normalizeSapPo({ ...row, item: null })).toThrow();
  });
  it('menandai PO atau item yang ditutup/dihapus/error tidak aktif', () => {
    for (const field of ['headerDeleted', 'closed', 'error', 'lineDeleted']) {
      expect(normalizeSapPo({ ...row, [field]: 'X' }).inactive).toBe(true);
    }
  });
  it('memakai bulan WIB saat UTC masih bulan sebelumnya dan tidak menyamakan UOM berbeda', () => {
    expect(sapPoMonth(new Date('2026-10-31T17:00:00Z'))).toBe('2026-11');
    expect(samePoUnit('PC ', 'pcs')).toBe(true);
    expect(samePoUnit('KG', 'PC')).toBe(false);
  });
});

describe('jadwal tarik PO (F-44)', () => {
  it('hanya pada tanggal tarik WIB, untuk bulan berikutnya', () => {
    expect(poPullTarget(new Date('2026-10-24T01:00:00Z'), 24)).toBe('2026-11');
    // 23 Okt 17:30 UTC = 24 Okt 00:30 WIB
    expect(poPullTarget(new Date('2026-10-23T17:30:00Z'), 24)).toBe('2026-11');
    expect(poPullTarget(new Date('2026-10-23T10:00:00Z'), 24)).toBeNull();
    expect(poPullTarget(new Date('2026-12-20T03:00:00Z'), 20)).toBe('2027-01');
    expect(() => poPullTarget(new Date(), 29)).toThrow();
  });
  it('addMonths melintasi tahun', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
  });
});
