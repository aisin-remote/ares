import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { Transaction, ISOLATION_LEVEL } from 'mssql';
import '@ares/db';
import { StagingDbService } from './staging-db.service';
import { writeSapOrder } from './sap-order.gateway';

// SQL Server checks use session-private temp tables; no permanent staging rows are written.
describe.runIf(process.env.STAGING_INTEGRATION_TEST === 'true')('order gateway against SQL Server', () => {
  it('inserts H/L once, preserves SAP fields, detects conflicts, cancels and rolls back partial writes', async () => {
    vi.stubEnv('STAGING_ORDER_KUB_KANSI', '1');
    const staging = new StagingDbService();
    const pool = await staging.connect();
    const tx = new Transaction(pool);
    await tx.begin(ISOLATION_LEVEL.SERIALIZABLE);
    try {
      await tx.request().batch(`
        SELECT TOP(0) * INTO #ARES_ORDER_H FROM dbo.TT_PURCHASE_ORDER_H;
        SELECT TOP(0) * INTO #ARES_ORDER_L FROM dbo.TT_PURCHASE_ORDER_L;
        ALTER TABLE #ARES_ORDER_H ADD DEFAULT('0') FOR CHR_FLG_KAIGAI;
        ALTER TABLE #ARES_ORDER_H ADD DEFAULT('0') FOR CHR_FLG_DELETE;
        ALTER TABLE #ARES_ORDER_H ADD DEFAULT('0') FOR CHR_FLG_PRINT;
        ALTER TABLE #ARES_ORDER_H ADD DEFAULT('0') FOR CHR_FLG_INS_R3;
        ALTER TABLE #ARES_ORDER_H ADD DEFAULT('0') FOR CHR_FLG_UPD_R3;
        ALTER TABLE #ARES_ORDER_H ADD DEFAULT('0') FOR CHR_FLG_DEL_R3;
        ALTER TABLE #ARES_ORDER_H ADD DEFAULT('F') FOR CHR_FLAG_DOWNLOAD;
        ALTER TABLE #ARES_ORDER_L ADD DEFAULT(' ') FOR CHR_KD_CONTAINER;
        ALTER TABLE #ARES_ORDER_L ADD DEFAULT(0) FOR INT_KD_CASE_FROM;
        ALTER TABLE #ARES_ORDER_L ADD DEFAULT(0) FOR INT_KD_CASE_TO;
        ALTER TABLE #ARES_ORDER_L ADD DEFAULT(0) FOR INT_SUR_RECQTY;
        ALTER TABLE #ARES_ORDER_L ADD DEFAULT('0') FOR CHR_REC_END;
      `);
      const po = await tx.request().query<{ poNo: string; supplier: string; material: string; uom: string; item: number }>(`
        SELECT TOP(1) RTRIM(H.CHR_PO_NO) AS poNo,RTRIM(H.CHR_SUPPLIER_ID) AS supplier,
          RTRIM(L.CHR_PART_NO) AS material,RTRIM(L.CHR_UNIT) AS uom,L.CHR_PO_LINENO AS item
        FROM dbo.TT_PO_HEADER H JOIN dbo.TT_PO_LINE L ON L.CHR_PO_NO=H.CHR_PO_NO
        WHERE H.CHR_SUPPLIER_ID='B1000' AND L.CHR_PART_NO='Y201JE006' AND L.CHR_SLOC<>'' ORDER BY H.CHR_PO_NO DESC
      `);
      expect(po.recordset).toHaveLength(1);
      const source = po.recordset[0]!;
      const payload = { orderNo: '726120399900', supplier: source.supplier, deliveryDate: '2026-12-03', arrivalTime: '16:00:00',
        createdAt: '2026-12-03T01:00:00.000Z', cycle: [1, 1, 0], bin: 1,
        items: [{ line: 1, material: source.material, partNo: source.material, uom: source.uom, backNo: 'TTI1',
          qty: 50, boxes: 1, qtyPerBox: 50, poNo: source.poNo, poItem: String(source.item).padStart(5, '0') }] };
      let failOnLine = false;
      const privateTx = { request() {
        const request = tx.request();
        const query = request.query.bind(request);
        request.query = ((sql: string) => {
          if (failOnLine && sql.includes('INSERT INTO dbo.TT_PURCHASE_ORDER_L')) throw new Error('test detail failure');
          return query(sql.replaceAll('dbo.TT_PURCHASE_ORDER_H', '#ARES_ORDER_H').replaceAll('dbo.TT_PURCHASE_ORDER_L', '#ARES_ORDER_L'));
        }) as typeof request.query;
        return request;
      } } as Transaction;
      await writeSapOrder(privateTx, payload);
      await tx.request().query(`UPDATE #ARES_ORDER_L SET INT_SUR_RECQTY=20,INT_OUTSTAND_QTY=30; UPDATE #ARES_ORDER_H SET CHR_FLG_INS_R3='1'`);
      await writeSapOrder(privateTx, payload);
      expect((await tx.request().query('SELECT * FROM #ARES_ORDER_H')).recordset).toHaveLength(1);
      const lines = (await tx.request().query('SELECT * FROM #ARES_ORDER_L')).recordset;
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ INT_SUR_QTY: 50, INT_SUR_RECQTY: 20, INT_OUTSTAND_QTY: 30 });
      await expect(writeSapOrder(privateTx, { ...payload, items: [{ ...payload.items[0], qty: 100 }] })).rejects.toThrow('berbeda');
      await expect(writeSapOrder(privateTx, { ...payload, items: [{ ...payload.items[0], material: 'WRONG' }] })).rejects.toThrow('tidak cocok');
      await writeSapOrder(privateTx, payload, true);
      await writeSapOrder(privateTx, payload, true);
      const [cancelled] = (await tx.request().query('SELECT CHR_FLG_DELETE,CHR_FLG_INS_R3 FROM #ARES_ORDER_H')).recordset;
      expect(cancelled).toMatchObject({ CHR_FLG_DELETE: '1', CHR_FLG_INS_R3: '1' });
      await tx.request().query('SAVE TRANSACTION before_failed_order');
      failOnLine = true;
      await expect(writeSapOrder(privateTx, { ...payload, orderNo: '726120399800' })).rejects.toThrow('test detail failure');
      await tx.request().query('ROLLBACK TRANSACTION before_failed_order');
      expect((await tx.request().query("SELECT * FROM #ARES_ORDER_H WHERE CHR_PDS_NO='726120399800'")).recordset).toHaveLength(0);
    } finally {
      await tx.rollback();
      await staging.onModuleDestroy();
      vi.unstubAllEnvs();
    }
  });
});
