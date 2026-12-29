import { describe, expect, it } from 'vitest';
import { receiptMaterialDocument, readStagingGrResult, validateGrForSap } from './sap';

const valid = {
  plant: 'BODY',
  vendorNo: 'J901',
  items: [
    {
      poNo: '4500000123',
      poItem: '00010',
      material: '423175-10610',
      qty: 80,
      uom: 'PC',
      poMatchesVendor: true,
      poMatchesPart: true,
      poOpenQty: 100,
    },
  ],
};

describe('validasi GR sebelum SAP', () => {
  it('menerima GR yang lengkap dan masih berada dalam open quantity PO', () => {
    expect(validateGrForSap(valid)).toEqual([]);
  });

  it('menjelaskan seluruh data yang membuat GR harus ditahan', () => {
    expect(
      validateGrForSap({
        plant: '',
        vendorNo: null,
        items: [
          {
            poNo: '',
            poItem: '',
            material: '',
            qty: 0,
            uom: '',
            poMatchesVendor: false,
            poMatchesPart: false,
            poOpenQty: 0,
          },
        ],
      }),
    ).toEqual([
      'Kode plant belum tersedia',
      'Nomor SAP supplier belum tersedia',
      'Baris 1: nomor PO belum tersedia',
      'Baris 1: item PO belum tersedia',
      'Baris 1: material SAP belum tersedia',
      'Baris 1: quantity harus lebih dari 0',
      'Baris 1: UOM belum tersedia',
      'Baris 1: PO tidak aktif untuk supplier ini',
      'Baris 1: item PO tidak sesuai dengan part',
    ]);
  });

  it('menolak quantity yang melebihi sisa PO', () => {
    expect(
      validateGrForSap({
        ...valid,
        items: [{ ...valid.items[0]!, qty: 101 }],
      }),
    ).toEqual(['Baris 1: quantity 101 melebihi sisa PO 100']);
  });

  it('menolak receipt tanpa barang', () => {
    expect(validateGrForSap({ ...valid, items: [] })).toEqual([
      'Receipt tidak memiliki barang yang diterima',
    ]);
  });
});

describe('hasil GR dari staging (F-45)', () => {
  const row = { errorFlag: '', errorMessage: '', docNumber: '', docYear: '' };
  it('nomor material document berarti terposting, disimpan bersama tahunnya', () => {
    expect(readStagingGrResult({ ...row, errorFlag: 'S', errorMessage: 'Success Create 5001087223', docNumber: '5001087223', docYear: '2026' }))
      .toEqual({ status: 'POSTED', sapDocNumber: '5001087223/2026' });
    expect(readStagingGrResult({ ...row, docNumber: ' 5001087223 ' })).toEqual({ status: 'POSTED', sapDocNumber: '5001087223' });
  });

  it('flag selain S tanpa nomor berarti ditolak SAP, dengan pesannya', () => {
    expect(readStagingGrResult({ ...row, errorFlag: 'E', errorMessage: ' PO 4500000123 sudah tutup ' }))
      .toEqual({ status: 'FAILED', message: 'PO 4500000123 sudah tutup' });
    expect(readStagingGrResult({ ...row, errorFlag: 'x' })).toEqual({ status: 'FAILED', message: 'SAP menolak GR (flag X)' });
  });

  it('belum diproses, flag S tanpa nomor, atau baris tidak ada tetap menunggu', () => {
    expect(readStagingGrResult(row)).toEqual({ status: 'WAITING' });
    expect(readStagingGrResult({ ...row, errorFlag: 'S' })).toEqual({ status: 'WAITING' });
    expect(readStagingGrResult(undefined)).toEqual({ status: 'WAITING' });
  });
});

describe('Receipt Sheet setelah GR SAP', () => {
  const gr = { status: 'POSTED', sapDocNumber: '5001087223/2026' };
  it('mempertahankan nomor dan tahun SAP', () => {
    expect(receiptMaterialDocument('CLOSED', gr)).toBe(gr.sapDocNumber);
    expect(receiptMaterialDocument('CLOSED', { ...gr, sapDocNumber: ' 5001087223 ' })).toBe('5001087223');
  });
  it('menolak sesi terbuka, batal, dan GR yang belum berhasil', () => {
    for (const status of ['OPEN', 'CANCELLED']) expect(receiptMaterialDocument(status, gr)).toBeNull();
    expect(receiptMaterialDocument('CLOSED', null)).toBeNull();
    for (const status of ['PENDING', 'PROCESSING', 'STAGED', 'FAILED', 'HELD', 'SKIPPED'])
      expect(receiptMaterialDocument('CLOSED', { ...gr, status })).toBeNull();
    for (const sapDocNumber of [null, ' ', '0000000000', 'FAKE-123', '../x'])
      expect(receiptMaterialDocument('CLOSED', { ...gr, sapDocNumber })).toBeNull();
  });
});
