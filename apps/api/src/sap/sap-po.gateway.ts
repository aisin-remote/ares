import { Injectable } from '@nestjs/common';
import { VarChar } from 'mssql';
import { sapPoSourceRange, type SapPoRow } from '@ares/domain';
import { StagingDbService } from './staging-db.service';

/** Gateway baca saja: worker tidak pernah mengubah tabel SAP saat menarik PO. */
@Injectable()
export class SapPoGateway {
  constructor(private readonly staging: StagingDbService) {}

  /** PO yang berlaku pada bulan `month` (YYYY-MM), cutoff pembuatan tanggal 24. */
  async readPeriod(month: string): Promise<SapPoRow[]> {
    const range = sapPoSourceRange(month);
    const pool = await this.staging.connect();
    const result = await pool.request().input('from', VarChar(8), range.from).input('to', VarChar(8), range.to).query<SapPoRow>(`
      SELECT TOP (10001)
        h.CHR_PO_NO AS poNo, h.CHR_SUPPLIER_ID AS vendorNo, h.CHR_CREATE_DATE2 AS createdDate,
        h.CHR_STATUS AS status, h.CHR_DEL_FLAG AS headerDeleted, h.CHR_CLOSE_FLAG AS closed,
        h.CHR_ERROR_FLAG AS error, l.CHR_PO_LINENO AS item, l.CHR_PART_NO AS material,
        l.CHR_QTY AS quantity, l.CHR_UNIT AS uom, l.CHR_PLANT_NO AS plant, l.CHR_DEL_FLAG AS lineDeleted,
        p.CHR_PART_NAME AS partName, p.CHR_PART_NO_DASH AS partNoDash
      FROM dbo.TT_PO_HEADER h
      LEFT JOIN dbo.TT_PO_LINE l ON l.CHR_PO_NO = h.CHR_PO_NO
      LEFT JOIN dbo.TM_PARTS p ON p.CHR_PART_NO = l.CHR_PART_NO
      WHERE LTRIM(RTRIM(h.CHR_CREATE_DATE2)) >= @from
        AND LTRIM(RTRIM(h.CHR_CREATE_DATE2)) < @to
      ORDER BY h.CHR_PO_NO, l.CHR_PO_LINENO
    `);
    // Jangan menerapkan snapshot terpotong. Tambahkan paging bila volume pilot melewati batas ini.
    if (result.recordset.length > 10000) throw new Error('PO bulan ini melebihi 10.000 item; sinkronisasi belum diterapkan');
    return result.recordset;
  }
}
