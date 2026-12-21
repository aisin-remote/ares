import { Injectable } from '@nestjs/common';
import { BigInt as SqlBigInt, Int, VarChar } from 'mssql';
import { StagingDbService } from './staging-db.service';

export interface SapOutboundRow {
  document: number | string; item: number | string; material: string; quantity: number; uom: string;
  plant: string; fromSloc: string; toSloc: string; date: string; time: string | null;
  transaction: string; movement: string; lineMovement: string | null;
  supplierCode: string | null; supplierCount: number;
}

export function normalizeOutbound(row: SapOutboundRow) {
  const material = row.material?.trim() ?? '';
  const fromSloc = row.fromSloc.trim();
  const toSloc = row.toSloc.trim();
  const document = Number(row.document);
  const item = Number(row.item);
  if (row.transaction.trim() !== 'STRM' || row.movement.trim() !== '311'
    || !['', '311'].includes(row.lineMovement?.trim() ?? '') || !/^WH\w{2}$/.test(fromSloc) || !/^WP\w{2}$/.test(toSloc))
    throw new Error('Bukan transaksi pengeluaran material dari gudang ke produksi.');
  if (![document, item, row.quantity].every(value => Number.isSafeInteger(value) && value > 0)
    || row.quantity > 2_147_483_647 || !material || material.length > 40)
    throw new Error('Nomor transaksi, part, atau qty dari SAP tidak lengkap.');
  const date = row.date.trim();
  const time = row.time?.trim() || '000000';
  if (!/^\d{8}$/.test(date) || !/^(?:[01]\d|2[0-3])[0-5]\d[0-5]\d$/.test(time))
    throw new Error('Tanggal transaksi dari SAP tidak terbaca.');
  const day = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  const occurredAt = new Date(`${day}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}+07:00`);
  if (!Number.isFinite(occurredAt.getTime()) || new Date(occurredAt.getTime() + 7 * 3600_000).toISOString().slice(0, 10) !== day)
    throw new Error('Tanggal transaksi dari SAP tidak terbaca.');
  if (Number(row.supplierCount) !== 1 || !row.supplierCode?.trim())
    throw new Error(Number(row.supplierCount) > 1
      ? `Part ${material} punya ${Number(row.supplierCount)} supplier di master SAP. ARES butuh satu supplier saja; minta tim SAP merapikannya.`
      : `Part ${material} belum punya supplier di master SAP. Minta tim SAP melengkapinya.`);
  return { ...row, document, item, material, fromSloc, toSloc, uom: row.uom.trim().toUpperCase(),
    plant: row.plant.trim(), supplierCode: row.supplierCode.trim(), occurredAt };
}

const COLUMNS = `H.INT_NUMBER AS document, L.INT_NUMBER_ITEM AS item,
        RTRIM(L.CHR_PART_NO) AS material, L.INT_TOTAL_QTY AS quantity, L.CHR_UOM AS uom,
        H.CHR_PLANT AS plant, L.CHR_SLOC_FROM AS fromSloc, L.CHR_SLOC_TO AS toSloc,
        H.CHR_DATE AS date, H.CHR_TIME_ENTRY AS time, H.CHR_TYPE_TRANS AS [transaction],
        H.CHR_MVMT_TYPE AS movement, L.CHR_MVMT_TYPE_L AS lineMovement,
        V.supplierCode, V.supplierCount`;
const SOURCE = `FROM dbo.TT_GOODS_MOVEMENT_H H
      INNER JOIN dbo.TT_GOODS_MOVEMENT_L L ON L.INT_NUMBER = H.INT_NUMBER
      OUTER APPLY (
        SELECT MIN(RTRIM(VP.CHR_SUPPLIER_ID)) AS supplierCode, COUNT(DISTINCT VP.CHR_SUPPLIER_ID) AS supplierCount
        FROM dbo.TM_VENDOR_PARTS VP
        INNER JOIN dbo.TM_VENDOR V ON V.CHR_SUPPLIER_ID = VP.CHR_SUPPLIER_ID
        INNER JOIN dbo.TM_PARTS P ON P.CHR_PART_NO = VP.CHR_PART_NO
        WHERE VP.CHR_PART_NO = L.CHR_PART_NO AND ISNULL(RTRIM(V.CHR_DEL_FLAG), '') IN ('', '0')
          AND ISNULL(RTRIM(P.CHR_FLAG_DELETE), '') IN ('', '0')
      ) V
      WHERE H.CHR_TYPE_TRANS = 'STRM' AND H.CHR_MVMT_TYPE = '311'
        AND L.CHR_SLOC_FROM LIKE 'WH__' AND L.CHR_SLOC_TO LIKE 'WP__'`;

@Injectable()
export class SapOutboundGateway {
  constructor(private readonly staging: StagingDbService) {}

  async read(after: number, from: string, limit: number): Promise<SapOutboundRow[]> {
    const pool = await this.staging.connect();
    const result = await pool.request().input('after', SqlBigInt, after).input('from', VarChar(8), from.replace(/-/g, ''))
      .input('limit', Int, limit).query<SapOutboundRow>(`
      SELECT TOP (@limit) ${COLUMNS}
      ${SOURCE}
        AND L.INT_NUMBER_ITEM > @after
        AND (H.CHR_DATE >= @from OR H.CHR_DATE_ENTRY >= @from OR L.CHR_DATE_ENTRY >= @from)
      ORDER BY L.INT_NUMBER_ITEM`);
    return result.recordset;
  }

  /** Baca ulang baris tertentu: dipakai mencoba lagi baris yang sebelumnya gagal. */
  async readItems(items: number[]): Promise<SapOutboundRow[]> {
    if (!items.length) return [];
    const request = (await this.staging.connect()).request();
    items.forEach((item, index) => request.input(`item${index}`, SqlBigInt, item));
    const result = await request.query<SapOutboundRow>(`
      SELECT ${COLUMNS}
      ${SOURCE}
        AND L.INT_NUMBER_ITEM IN (${items.map((_, index) => `@item${index}`).join(',')})
      ORDER BY L.INT_NUMBER_ITEM`);
    return result.recordset;
  }
}
