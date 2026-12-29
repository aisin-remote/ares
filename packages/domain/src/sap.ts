export interface GrSapItemValidation {
  poNo: string | null;
  poItem: string | null;
  material: string | null;
  qty: number;
  uom: string | null;
  poMatchesVendor: boolean;
  poMatchesPart: boolean;
  poOpenQty: number | null;
}

export interface GrSapValidation {
  plant: string | null;
  vendorNo: string | null;
  items: GrSapItemValidation[];
}

/** Menahan GR yang belum cukup aman untuk diposting ke PO SAP. */
export function validateGrForSap(input: GrSapValidation): string[] {
  const errors: string[] = [];
  if (!input.plant?.trim()) errors.push('Kode plant belum tersedia');
  if (!input.vendorNo?.trim()) errors.push('Nomor SAP supplier belum tersedia');
  if (input.items.length === 0) return [...errors, 'Receipt tidak memiliki barang yang diterima'];

  input.items.forEach((item, index) => {
    const prefix = `Baris ${index + 1}:`;
    if (!item.poNo?.trim()) errors.push(`${prefix} nomor PO belum tersedia`);
    if (!item.poItem?.trim()) errors.push(`${prefix} item PO belum tersedia`);
    if (!item.material?.trim()) errors.push(`${prefix} material SAP belum tersedia`);
    if (!Number.isInteger(item.qty) || item.qty <= 0)
      errors.push(`${prefix} quantity harus lebih dari 0`);
    if (!item.uom?.trim()) errors.push(`${prefix} UOM belum tersedia`);
    if (!item.poMatchesVendor) errors.push(`${prefix} PO tidak aktif untuk supplier ini`);
    if (!item.poMatchesPart) errors.push(`${prefix} item PO tidak sesuai dengan part`);
    if (item.poOpenQty != null && item.qty > item.poOpenQty)
      errors.push(`${prefix} quantity ${item.qty} melebihi sisa PO ${item.poOpenQty}`);
  });
  return errors;
}

/** Kolom hasil SAP pada TT_PURCHASE_RECEIPT_H staging, sudah dirapikan (trim). */
export interface StagingGrRow {
  errorFlag: string;
  errorMessage: string;
  docNumber: string;
  docYear: string;
}

export type StagingGrResult =
  | { status: 'WAITING' }
  | { status: 'POSTED'; sapDocNumber: string }
  | { status: 'FAILED'; message: string };

/**
 * F-45: hasil posting GR dibaca dari baris staging. Nomor material document
 * (`CHR_RPTNO_R3`) berarti GR sudah ada di SAP — data lama selalu disertai
 * flag `S` dan pesan "Success Create <nomor>". Flag lain tanpa nomor berarti
 * SAP menolak. Selain itu SAP belum memprosesnya.
 *
 * ponytail: nilai flag gagal belum pernah terlihat di contoh data; semua flag
 * selain `S` dianggap gagal sampai tim SAP mengonfirmasi kodenya.
 */
export function readStagingGrResult(row: StagingGrRow | undefined): StagingGrResult {
  if (!row) return { status: 'WAITING' };
  const flag = row.errorFlag.trim().toUpperCase();
  const doc = row.docNumber.trim();
  if (doc) {
    const year = row.docYear.trim();
    return { status: 'POSTED', sapDocNumber: year ? `${doc}/${year}` : doc };
  }
  if (flag && flag !== 'S') {
    return { status: 'FAILED', message: row.errorMessage.trim() || `SAP menolak GR (flag ${flag})` };
  }
  return { status: 'WAITING' };
}

/** Nomor dokumen GR asli, termasuk tahun SAP bila tersedia. */
export function receiptMaterialDocument(status: string, gr?: { status: string | null; sapDocNumber: string | null } | null): string | null {
  if (status !== 'CLOSED' || gr?.status !== 'POSTED') return null;
  const doc = gr.sapDocNumber?.trim();
  return doc && /^(?!0+(?:\/|$))\d+(?:\/\d{4})?$/.test(doc) ? doc : null;
}
