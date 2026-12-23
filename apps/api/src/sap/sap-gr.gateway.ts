import { Int, VarChar, Transaction, ISOLATION_LEVEL, type Request } from 'mssql';
import { z } from 'zod';
import { samePoUnit, type StagingGrRow } from '@ares/domain';
import type { StagingDbService } from './staging-db.service';

const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[\x20-\x7e]+$/);
const quantity = z.number().int().positive().max(2147483647);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Tanggal tidak valid');
export const sapGrSchema = z.object({
  docType: z.literal('GR'), idempotencyKey: text(22), deliveryNote: text(12), vendorNo: text(10),
  postingDate: isoDate,
  // Kolom informasi header seperti data lama; VB tidak mengirimnya ke SAP.
  // Opsional supaya snapshot outbox lama tetap valid.
  vendorName: z.string().trim().max(60).optional(), bin: z.number().int().min(0).max(2147483647).optional(),
  retribe: z.boolean().optional(), retribeDate: isoDate.optional(),
  items: z.array(z.object({
    material: text(18), qty: quantity, uom: text(3), poNo: text(10), poItem: z.string().regex(/^\d{5}$/),
    boxes: z.number().int().min(0).max(2147483647).optional(), backNo: z.string().trim().max(20).optional(),
  })).min(1),
}).superRefine((gr, ctx) => {
  if (new Set(gr.items.map(item => item.poNo)).size !== 1)
    ctx.addIssue({ code: 'custom', message: 'Satu receipt harus mengacu satu nomor PO' });
  const keys = gr.items.map(item => `${item.poNo}:${item.poItem}:${item.material}`);
  if (new Set(keys).size !== keys.length)
    ctx.addIssue({ code: 'custom', message: 'Item PO/material dalam receipt duplikat' });
});
export type SapGrPayload = z.infer<typeof sapGrSchema>;
export class StagingGrValidationError extends Error {}
const clean = (value: unknown) => String(value ?? '').trim();

function stamp(date: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const part = (name: string) => parts.find(value => value.type === name)!.value;
  return { date: part('year') + part('month') + part('day'), time: part('hour') + part('minute') + part('second') };
}

/**
 * F-45: kolom hasil SAP untuk GR milik ARES, dikunci dengan nomor receipt di
 * CHR_REMARKS. Hanya SELECT; dipecah 500 kunci per query (batas parameter 2100).
 */
export async function readSapGrResults(db: { request(): Request }, receiptNos: readonly string[]) {
  const out = new Map<string, StagingGrRow>();
  for (let start = 0; start < receiptNos.length; start += 500) {
    const chunk = receiptNos.slice(start, start + 500);
    const request = db.request();
    chunk.forEach((no, index) => request.input(`k${index}`, VarChar(30), `ARES-GR:${no}`));
    const result = await request.query<Record<string, unknown>>(`
      SELECT CHR_REMARKS,CHR_ERROR_FLAG_R3,CHR_ERROR_MSG_R3,CHR_RPTNO_R3,CHR_RPTNO_R3_Y FROM dbo.TT_PURCHASE_RECEIPT_H
      WHERE CHR_NUB_PC='ARES' AND CHR_REMARKS IN (${chunk.map((_, index) => `@k${index}`).join(',')})
    `);
    for (const row of result.recordset) out.set(clean(row.CHR_REMARKS).slice('ARES-GR:'.length), {
      errorFlag: clean(row.CHR_ERROR_FLAG_R3), errorMessage: clean(row.CHR_ERROR_MSG_R3),
      docNumber: clean(row.CHR_RPTNO_R3), docYear: clean(row.CHR_RPTNO_R3_Y),
    });
  }
  return out;
}

/** Caller owns begin/commit/rollback; integration checks redirect writes to private SQL temp tables. */
export async function writeSapGr(tx: Transaction, input: unknown): Promise<void> {
  const parsed = sapGrSchema.safeParse(input);
  if (!parsed.success) throw new StagingGrValidationError(parsed.error.issues
    .map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; '));
  const gr = parsed.data;
  const reference = `ARES-GR:${gr.idempotencyKey}`;
  const poNo = gr.items[0]!.poNo;
  const date = gr.postingDate.replaceAll('-', '');
  // CHR_PDS_NO berukuran 12 karakter; SAP memproses receipt dengan awalan D.
  // Nomor Order Sheet 12 karakter memakai digit pertama untuk plant pada ARES.
  const pdsSuffix = gr.deliveryNote.length === 12 ? gr.deliveryNote.slice(1) : gr.deliveryNote;
  const pdsNo = gr.deliveryNote.startsWith('D') ? gr.deliveryNote : `D${pdsSuffix}`;
  const request = () => tx.request().input('reference', VarChar(30), reference)
    .input('orderNo', VarChar(12), pdsNo).input('legacyOrderNo', VarChar(12), gr.deliveryNote);
  await request().input('legacyLock', VarChar(255), `ARES:RECEIPT:${gr.deliveryNote}`)
    .input('lock', VarChar(255), `ARES:RECEIPT:${pdsNo}`).query(`
    DECLARE @result int;
    EXEC @result = sys.sp_getapplock @Resource=@legacyLock, @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=15000;
    IF @result < 0 THROW 50001, 'Receipt staging sedang diproses; coba kembali', 1;
    IF @lock <> @legacyLock
    BEGIN
      EXEC @result = sys.sp_getapplock @Resource=@lock, @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=15000;
      IF @result < 0 THROW 50001, 'Receipt staging sedang diproses; coba kembali', 1;
    END;
  `);
  const existing = await request().query<Record<string, unknown>>(`
    SELECT * FROM dbo.TT_PURCHASE_RECEIPT_H WITH (UPDLOCK,HOLDLOCK) WHERE CHR_REMARKS=@reference
  `);
  if (existing.recordset.length > 1) throw new StagingGrValidationError('Referensi receipt staging duplikat; perlu rekonsiliasi');
  const header = existing.recordset[0];
  if (header) {
    const existingPdsNo = clean(header.CHR_PDS_NO);
    if (![pdsNo, gr.deliveryNote].includes(existingPdsNo) || clean(header.CHR_PONO_R3) !== poNo ||
        clean(header.CHR_REQ_DATE) !== date || clean(header.CHR_SUPPLIER_ID) !== gr.vendorNo ||
        clean(header.CHR_NUB_PC) !== 'ARES')
      throw new StagingGrValidationError('Header receipt staging berbeda dari snapshot ARES; tidak ditimpa');
    const lines = await request().input('existingPdsNo', VarChar(12), existingPdsNo)
      .input('sequence', Int, Number(header.INT_PDS_PROCSEQ)).query<Record<string, unknown>>(`
      SELECT * FROM dbo.TT_PURCHASE_RECEIPT_L WHERE CHR_PDS_NO=@existingPdsNo AND INT_PDS_PROCSEQ=@sequence
      ORDER BY INT_PDS_LINENO
    `);
    if (lines.recordset.length !== gr.items.length || gr.items.some((item, index) => {
      const line = lines.recordset[index]!;
      return Number(line.INT_PDS_LINENO) !== index + 1 || clean(line.CHR_PART_NO) !== item.material ||
        Number(line.INT_RECQTY) !== item.qty || clean(line.CHR_PONO_R3) !== item.poNo ||
        clean(line.CHR_PONO_LINE_R3) !== item.poItem;
    })) throw new StagingGrValidationError('Detail receipt staging berbeda dari snapshot ARES; tidak ditimpa');
    return;
  }
  const source = await tx.request().input('po', VarChar(10), poNo).input('supplier', VarChar(10), gr.vendorNo).query<{
    item: number; material: string; unit: string; qty: string; sloc: string;
  }>(`SELECT L.CHR_PO_LINENO AS item,L.CHR_PART_NO AS material,L.CHR_UNIT AS unit,L.CHR_QTY AS qty,L.CHR_SLOC AS sloc
      FROM dbo.TT_PO_HEADER H INNER JOIN dbo.TT_PO_LINE L ON L.CHR_PO_NO=H.CHR_PO_NO
      WHERE H.CHR_PO_NO=@po AND H.CHR_SUPPLIER_ID=@supplier
        AND ISNULL(RTRIM(H.CHR_DEL_FLAG),'') IN ('','0') AND ISNULL(RTRIM(L.CHR_DEL_FLAG),'') IN ('','0')`);
  const items = gr.items.map(item => {
    const matches = source.recordset.filter(row => Number(row.item) === Number(item.poItem) && clean(row.material) === item.material);
    const row = matches[0];
    if (matches.length !== 1 || !row || !samePoUnit(clean(row.unit), item.uom))
      throw new StagingGrValidationError(`PO ${poNo}/${item.poItem}: supplier, material atau satuan tidak cocok dengan staging`);
    const qty = Number(clean(row.qty));
    if (!Number.isSafeInteger(qty) || qty < item.qty)
      throw new StagingGrValidationError(`PO ${poNo}/${item.poItem}: qty penerimaan melebihi qty PO atau qty PO tidak valid`);
    const sloc = clean(row.sloc);
    if (!sloc || sloc.length > 20) throw new StagingGrValidationError(`SLOC PO ${poNo}/${item.poItem} belum tersedia`);
    return { ...item, sloc, poQty: qty };
  });
  // Nomor proses membedakan receipt yang mempunyai PDS sama, termasuk nomor dari plant lain.
  // Pertahankan urutan proses dan perhitungan qty ketika receipt lama masih memakai PDS numerik.
  const next = await request().query<{ sequence: number }>(`
    SELECT ISNULL(MAX(INT_PDS_PROCSEQ),0)+1 AS sequence FROM dbo.TT_PURCHASE_RECEIPT_H WITH (UPDLOCK,HOLDLOCK)
    WHERE CHR_PDS_NO IN (@orderNo,@legacyOrderNo)
  `);
  const sequence = Number(next.recordset[0]?.sequence);
  if (!Number.isSafeInteger(sequence) || sequence <= 0 || sequence > 2147483647)
    throw new StagingGrValidationError('Nomor proses receipt staging tidak valid');
  const now = stamp(new Date());
  await request().input('sequence', Int, sequence).input('po', VarChar(10), poNo).input('supplier', VarChar(10), gr.vendorNo)
    .input('date', VarChar(8), date).input('entryDate', VarChar(8), now.date).input('time', VarChar(6), now.time)
    .input('bin', Int, gr.bin ?? 0).input('retribe', Int, gr.retribe ? 1 : 0)
    .input('retribeDate', VarChar(8), gr.retribeDate?.replaceAll('-', '') ?? '')
    .input('supplierName', VarChar(60), gr.vendorName ?? '').query(`
      INSERT INTO dbo.TT_PURCHASE_RECEIPT_H
        (CHR_PDS_NO,INT_PDS_PROCSEQ,INT_PDS_DELNO,CHR_REQ_DATE,CHR_RECEIPT_DATE,CHR_PONO_R3,CHR_SUPPLIER_ID,
         CHR_UPLOAD,CHR_FLG_INS_R3,CHR_FLG_DEL,CHR_REMARKS,CHR_NUB_PC,CHR_USER,CHR_CREATE_DATE,CHR_CREATE_TIME,
         CHR_UPDATE_DATE,CHR_UPDATE_TIME,CHR_RPTNO_R3,CHR_RPTNO_R3_Y,CHR_ERROR_FLAG_R3,CHR_ERROR_MSG_R3,
         INT_NUB_BIN,INT_NUB_RETRIBE_BIN,CHR_RETRIBE_DELIVERY_DATE,CHR_SUPPLIER_NAME)
      VALUES (@orderNo,@sequence,0,@date,@date,@po,@supplier,'0','0','0',@reference,'ARES','ARES',@date,@time,
        @entryDate,@time,'','','','',@bin,@retribe,@retribeDate,@supplierName)
    `);
  for (const [index, item] of items.entries()) {
    const previous = await request().input('material', VarChar(18), item.material).input('po', VarChar(10), item.poNo)
      .input('item', VarChar(5), item.poItem).input('sequence', Int, sequence).query<{ qty: number }>(`
        SELECT ISNULL(SUM(L.INT_RECQTY),0) AS qty FROM dbo.TT_PURCHASE_RECEIPT_L L
        INNER JOIN dbo.TT_PURCHASE_RECEIPT_H H ON H.CHR_PDS_NO=L.CHR_PDS_NO AND H.INT_PDS_PROCSEQ=L.INT_PDS_PROCSEQ
        WHERE L.CHR_PDS_NO IN (@orderNo,@legacyOrderNo)
          AND NOT (L.CHR_PDS_NO=@orderNo AND L.INT_PDS_PROCSEQ=@sequence) AND L.CHR_PART_NO=@material
          AND L.CHR_PONO_R3=@po AND L.CHR_PONO_LINE_R3=@item AND ISNULL(H.CHR_FLG_DEL,'0')<>'1'
      `);
    const cumulative = Number(previous.recordset[0]?.qty ?? 0) + item.qty;
    if (!Number.isSafeInteger(cumulative) || cumulative <= 0 || cumulative > item.poQty || cumulative > 2147483647)
      throw new StagingGrValidationError('Akumulasi qty receipt staging tidak valid');
    await request().input('sequence', Int, sequence).input('line', Int, index + 1)
      .input('material', VarChar(18), item.material).input('qty', Int, item.qty).input('total', Int, cumulative)
      .input('po', VarChar(10), item.poNo).input('item', VarChar(5), item.poItem).input('poLine', Int, Number(item.poItem))
      .input('back', VarChar(20), item.backNo ?? '').input('boxes', Int, item.boxes ?? 0)
      .input('sloc', VarChar(20), item.sloc).input('date', VarChar(8), date)
      .input('entryDate', VarChar(8), now.date).input('time', VarChar(6), now.time).query(`
        INSERT INTO dbo.TT_PURCHASE_RECEIPT_L
          (CHR_PDS_NO,INT_PDS_PROCSEQ,INT_PDS_DELNO,INT_PDS_LINENO,CHR_PART_NO,INT_RECQTY,INT_SUM_RECQTY,
           CHR_RECQTY,INT_PO_LINENO,CHR_PONO_R3,CHR_PONO_LINE_R3,CHR_BACK_NO,CHR_RECEIPT_BOX,CHR_RECEIPT_PART,
           CHR_LOCATION,CHR_DOC_DATE,CHR_SER_NO,CHR_BATCH_NO,CHR_INV_NO,CHR_REC_END,CHR_REC_END_R3,
           CHR_USERUP,CHR_CREATE_DATE,CHR_CREATE_TIME,CHR_UPDATE_DATE,CHR_UPDATE_TIME)
        VALUES (@orderNo,@sequence,0,@line,@material,@qty,@total,@qty,@poLine,@po,@item,@back,@boxes,@qty,
          @sloc,@date,'','','','0','0','ARES',@date,@time,@entryDate,@time)
      `);
  }
}

export async function stageSapGr(staging: StagingDbService, payload: unknown): Promise<void> {
  const tx = new Transaction(await staging.connect());
  await tx.begin(ISOLATION_LEVEL.SERIALIZABLE);
  try {
    await writeSapGr(tx, payload);
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
}
