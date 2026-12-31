import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { Transaction, ISOLATION_LEVEL } from 'mssql';
import '@ares/db';
import { StagingDbService } from './staging-db.service';
import { readSapGrResults, writeSapGr, type SapGrPayload } from './sap-gr.gateway';

const payload: SapGrPayload = {
  docType: 'GR', idempotencyKey: 'RCP-261204-TEST', deliveryNote: '726120300100', vendorNo: 'B1000', postingDate: '2026-12-04',
  vendorName: 'TRI TECHNO INDONESIA, PT', bin: 2, retribe: true, retribeDate: '2026-12-05',
  items: [
    { material: 'Y201JE006', qty: 50, uom: 'PC', poNo: '6100000011', poItem: '00010', boxes: 1, backNo: 'TTI1' },
    { material: 'INGOT-TEST', qty: 225, uom: 'KG', poNo: '6100000011', poItem: '00020', boxes: 0 },
  ],
};

describe('validasi payload GR', () => {
  it('menolak data melebihi kolom, qty pecahan/nol, multi-PO dan tanggal tidak valid sebelum query', async () => {
    const tx = { request: vi.fn() } as unknown as Transaction;
    for (const value of [
      { ...payload, deliveryNote: 'ORDER-LEBIH-12-KARAKTER' }, { ...payload, postingDate: '2026-02-30' }, { ...payload, items: [] },
      ...[0, 1.5, 2147483648].map(qty => ({ ...payload, items: [{ ...payload.items[0], qty }] })),
      { ...payload, items: [{ ...payload.items[0], material: 'MATERIAL-LEBIH-18-KARAKTER' }] },
      { ...payload, items: [{ ...payload.items[0], poItem: '' }] },
      { ...payload, items: [payload.items[0], { ...payload.items[1], poNo: '6100000099' }] },
      { ...payload, items: [payload.items[0], payload.items[0]] },
      { ...payload, vendorName: 'N'.repeat(61) }, { ...payload, retribeDate: '2026-13-01' },
    ]) await expect(writeSapGr(tx, value)).rejects.toThrow();
    expect(tx.request).not.toHaveBeenCalled();
  });
});

// Only private temp tables are written; no uploadable request is created in real staging tables.
describe.runIf(process.env.STAGING_INTEGRATION_TEST === 'true')('GR writer SQL Server', () => {
  it('menulis receipt aktual H/L, menjaga hasil SAP saat retry, memberi proses berikutnya, dan rollback atomik', async () => {
    const staging = new StagingDbService();
    const tx = new Transaction(await staging.connect());
    await tx.begin(ISOLATION_LEVEL.SERIALIZABLE);
    try {
      await tx.request().batch(`
        SELECT TOP(0) * INTO #ARES_GR_H FROM dbo.TT_PURCHASE_RECEIPT_H;
        SELECT TOP(0) * INTO #ARES_GR_L FROM dbo.TT_PURCHASE_RECEIPT_L;
        CREATE TABLE #ARES_GR_PO_H (CHR_PO_NO char(10),CHR_SUPPLIER_ID char(10),CHR_DEL_FLAG char(1));
        CREATE TABLE #ARES_GR_PO_L (CHR_PO_NO char(10),CHR_PO_LINENO int,CHR_PART_NO char(18),
          CHR_UNIT char(3),CHR_QTY char(20),CHR_SLOC char(4),CHR_DEL_FLAG char(1));
        INSERT INTO #ARES_GR_PO_H VALUES ('6100000011','B1000','0');
        INSERT INTO #ARES_GR_PO_L VALUES ('6100000011',10,'Y201JE006','PC','300','WH70','0'),
          ('6100000011',20,'INGOT-TEST','KG','2250','WH70','0');
      `);
      let failOnSecondLine = false;
      let inserts = 0;
      const privateTx = { request() {
        const request = tx.request();
        const query = request.query.bind(request);
        request.query = ((command: string) => {
          if (failOnSecondLine && command.includes('INSERT INTO dbo.TT_PURCHASE_RECEIPT_L') && ++inserts === 2)
            throw new Error('test detail failure');
          return query(command.replaceAll('dbo.TT_PURCHASE_RECEIPT_H', '#ARES_GR_H')
            .replaceAll('dbo.TT_PURCHASE_RECEIPT_L', '#ARES_GR_L')
            .replaceAll('dbo.TT_PO_HEADER', '#ARES_GR_PO_H').replaceAll('dbo.TT_PO_LINE', '#ARES_GR_PO_L'));
        }) as typeof request.query;
        return request;
      } } as Transaction;
      await writeSapGr(privateTx, payload);
      const [header] = (await tx.request().query('SELECT * FROM #ARES_GR_H')).recordset;
      expect(header.CHR_PDS_NO.trim()).toBe('D26120300100');
      expect(header).toMatchObject({ INT_PDS_PROCSEQ: 1, CHR_UPLOAD: '0', CHR_REQ_DATE: '20261204', CHR_CREATE_DATE: '20261204',
        INT_NUB_BIN: 2, INT_NUB_RETRIBE_BIN: 1, CHR_RETRIBE_DELIVERY_DATE: '20261205' });
      expect(header.CHR_SUPPLIER_NAME.trim()).toBe('TRI TECHNO INDONESIA, PT');
      const items = (await tx.request().query('SELECT * FROM #ARES_GR_L ORDER BY INT_PDS_LINENO')).recordset;
      expect(items).toHaveLength(2);
      expect(items.map(line => line.INT_RECQTY)).toEqual([50, 225]);
      expect(items.map(line => line.CHR_RECEIPT_BOX)).toEqual([1, 0]);
      expect(items.every(line => line.INT_PDS_PROCSEQ === header.INT_PDS_PROCSEQ && line.CHR_PDS_NO === header.CHR_PDS_NO)).toBe(true);
      expect(items[0]).toMatchObject({ CHR_PONO_R3: '6100000011', CHR_PONO_LINE_R3: '00010', INT_PO_LINENO: 10 });
      await tx.request().query("UPDATE #ARES_GR_H SET CHR_UPLOAD='X',CHR_ERROR_FLAG_R3='S',CHR_RPTNO_R3='5000000001'; UPDATE #ARES_GR_L SET CHR_REC_END_R3='1'");
      await writeSapGr(privateTx, payload);
      const sent = (await tx.request().query('SELECT * FROM #ARES_GR_H')).recordset;
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ CHR_UPLOAD: 'X', CHR_ERROR_FLAG_R3: 'S', CHR_RPTNO_R3: '5000000001' });
      const results = await readSapGrResults(privateTx, ['RCP-261204-TEST', 'RCP-261204-NONE']);
      expect([...results]).toEqual([['RCP-261204-TEST', { errorFlag: 'S', errorMessage: '', docNumber: '5000000001', docYear: '' }]]);
      await expect(writeSapGr(privateTx, { ...payload, items: [{ ...payload.items[0], qty: 100 }] })).rejects.toThrow('berbeda');
      await expect(writeSapGr(privateTx, { ...payload, vendorNo: 'A10003' })).rejects.toThrow('berbeda');
      const wrong = { ...payload, idempotencyKey: 'RCP-261204-WRONG' };
      await expect(writeSapGr(privateTx, { ...wrong, vendorNo: 'A10003' })).rejects.toThrow('tidak cocok');
      await expect(writeSapGr(privateTx, { ...wrong, items: [{ ...payload.items[0], uom: 'KG' }] })).rejects.toThrow('tidak cocok');
      await writeSapGr(privateTx, { ...payload, idempotencyKey: 'RCP-261204-NEXT',
        items: payload.items.map((item, index) => ({ ...item, qty: index === 0 ? 25 : 100 })) });
      const cumulative = (await tx.request().query('SELECT INT_SUM_RECQTY FROM #ARES_GR_L WHERE INT_PDS_PROCSEQ=2 ORDER BY INT_PDS_LINENO')).recordset;
      expect(cumulative.map(line => line.INT_SUM_RECQTY)).toEqual([75, 325]);
      await tx.request().query('SAVE TRANSACTION before_excess_gr');
      await writeSapGr(privateTx, { ...payload, idempotencyKey: 'RCP-261204-EXCESS',
        items: [{ ...payload.items[0]!, qty: 301 }] });
      const excess = await tx.request().query('SELECT INT_RECQTY, INT_SUM_RECQTY FROM #ARES_GR_L WHERE INT_PDS_PROCSEQ=3');
      expect(excess.recordset[0]).toMatchObject({ INT_RECQTY: 301, INT_SUM_RECQTY: 376 });
      await tx.request().query('ROLLBACK TRANSACTION before_excess_gr');
      expect((await tx.request().query('SELECT * FROM #ARES_GR_H')).recordset).toHaveLength(2);
      await tx.request().query('SAVE TRANSACTION before_failed_gr');
      failOnSecondLine = true;
      await expect(writeSapGr(privateTx, { ...payload, idempotencyKey: 'RCP-261204-FAIL' })).rejects.toThrow('test detail failure');
      await tx.request().query('ROLLBACK TRANSACTION before_failed_gr');
      expect((await tx.request().query("SELECT * FROM #ARES_GR_H WHERE CHR_REMARKS='ARES-GR:RCP-261204-FAIL'")).recordset).toHaveLength(0);
      expect((await tx.request().query('SELECT * FROM #ARES_GR_L')).recordset).toHaveLength(4);

      failOnSecondLine = false;
      // Receipt yang sudah dikirim sebelum perubahan prefix harus tetap idempoten.
      await tx.request().query(`
        UPDATE #ARES_GR_H SET CHR_PDS_NO='726120300100' WHERE INT_PDS_PROCSEQ=1;
        UPDATE #ARES_GR_L SET CHR_PDS_NO='726120300100' WHERE INT_PDS_PROCSEQ=1;
      `);
      await writeSapGr(privateTx, payload);
      const legacy = (await tx.request().query("SELECT * FROM #ARES_GR_H WHERE CHR_REMARKS='ARES-GR:RCP-261204-TEST'")).recordset;
      expect(legacy).toHaveLength(1);
      expect(legacy[0].CHR_PDS_NO.trim()).toBe('726120300100');
      expect(legacy[0]).toMatchObject({ CHR_UPLOAD: 'X', CHR_RPTNO_R3: '5000000001' });
      await writeSapGr(privateTx, { ...payload, idempotencyKey: 'RCP-261204-LEGACY',
        items: payload.items.map((item, index) => ({ ...item, qty: index === 0 ? 25 : 100 })) });
      const afterLegacy = (await tx.request().query(`
        SELECT CHR_PDS_NO,INT_SUM_RECQTY FROM #ARES_GR_L WHERE INT_PDS_PROCSEQ=3 ORDER BY INT_PDS_LINENO
      `)).recordset;
      expect(afterLegacy.map(line => ({ ...line, CHR_PDS_NO: line.CHR_PDS_NO.trim() }))).toMatchObject([
        { CHR_PDS_NO: 'D26120300100', INT_SUM_RECQTY: 100 },
        { CHR_PDS_NO: 'D26120300100', INT_SUM_RECQTY: 425 },
      ]);

      // Counter Order Sheet per plant bisa sama; sequence receipt SAP tetap unik.
      await tx.request().query(`
        INSERT INTO #ARES_GR_PO_H VALUES ('6100000012','A10003','0');
        INSERT INTO #ARES_GR_PO_L VALUES ('6100000012',10,'Y201JE006','PC','300','WH70','0');
      `);
      const otherPlant = { ...payload, idempotencyKey: 'RCP-261204-PLANT', deliveryNote: '826120300100', vendorNo: 'A10003',
        items: [{ ...payload.items[0], poNo: '6100000012', qty: 15 }] };
      await writeSapGr(privateTx, otherPlant);
      await writeSapGr(privateTx, otherPlant);
      const otherHeader = (await tx.request().query("SELECT * FROM #ARES_GR_H WHERE CHR_REMARKS='ARES-GR:RCP-261204-PLANT'")).recordset;
      expect(otherHeader).toHaveLength(1);
      expect(otherHeader[0].CHR_PDS_NO.trim()).toBe('D26120300100');
      expect(otherHeader[0]).toMatchObject({ INT_PDS_PROCSEQ: 4 });
      const otherLine = (await tx.request().query('SELECT * FROM #ARES_GR_L WHERE INT_PDS_PROCSEQ=4')).recordset;
      expect(otherLine).toHaveLength(1);
      expect(otherLine[0]).toMatchObject({ CHR_PONO_R3: '6100000012', INT_SUM_RECQTY: 15, INT_RECQTY: 15 });
    } finally {
      await tx.rollback();
      await staging.onModuleDestroy();
    }
  });
});
