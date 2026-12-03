import { readStagingConfig } from './staging.config';
import { Int, VarChar, Transaction as SqlTransaction, ISOLATION_LEVEL } from 'mssql';
import { sapOrderSchema, StagingOrderValidationError, validateSapOrder, type SapOrderPayload } from './sap-order-outbox';
import type { StagingDbService } from './staging-db.service';

const clean = (value: unknown) => String(value ?? '').trim();
function stamp(date: Date) {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const part = (name: string) => parts.find(p => p.type === name)!.value;
  return { date: part('year') + part('month') + part('day'), time: part('hour') + part('minute') + part('second') };
}

/** Exposed for transaction-level checks; the caller owns begin/commit/rollback. */
export async function writeSapOrder(tx: SqlTransaction, payload: unknown, cancelled = false): Promise<void> {
  const errors = validateSapOrder(payload, !cancelled);
  if (errors.length) throw new StagingOrderValidationError(errors.join('; '));
  const order = sapOrderSchema.parse(payload);
  const kub = readStagingConfig().STAGING_ORDER_KUB_KANSI;
  if (!cancelled && !/^[\x21-\x7e]$/.test(kub)) throw new StagingOrderValidationError('STAGING_ORDER_KUB_KANSI harus satu karakter');
  const request = () => tx.request().input('orderNo', VarChar(15), order.orderNo).input('supplier', VarChar(8), order.supplier);
  await request().input('lock', VarChar(255), `ARES:ORDER:${order.orderNo}`).query(`
    DECLARE @result int;
    EXEC @result = sys.sp_getapplock @Resource=@lock, @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=15000;
    IF @result < 0 THROW 50001, 'Order staging sedang diproses; coba kembali', 1;
  `);
  const existing = await request().query<Record<string, unknown>>(`SELECT * FROM dbo.TT_PURCHASE_ORDER_H WITH (UPDLOCK,HOLDLOCK) WHERE CHR_PDS_NO=@orderNo`);
  if (existing.recordset.length > 1) throw new StagingOrderValidationError('Nomor Order Sheet staging dipakai lebih dari satu supplier');
  const header = existing.recordset[0];
  if (header && (clean(header.CHR_SUPPLIER_ID) !== order.supplier || clean(header.CHR_NUB_PC) !== 'ARES'))
    throw new StagingOrderValidationError('Nomor Order Sheet staging sudah dipakai dokumen lain');
  if (cancelled) {
    if (header) {
      const now = stamp(new Date());
      await request().input('date', VarChar(8), now.date).input('time', VarChar(6), now.time).query(`
        UPDATE dbo.TT_PURCHASE_ORDER_H SET CHR_FLG_DELETE='1', CHR_FLG_DEL_R3='0', CHR_UPDATE_DATE=@date, CHR_UPDATE_TIME=@time
        WHERE CHR_PDS_NO=@orderNo AND CHR_SUPPLIER_ID=@supplier AND CHR_NUB_PC='ARES' AND CHR_FLG_DELETE<>'1'
      `);
    }
    return;
  }
  const poNo = order.items[0]!.poNo;
  const po = await tx.request().input('po', VarChar(10), poNo).input('supplier', VarChar(8), order.supplier).query<{
    org: string; item: number; material: string; sloc: string;
  }>(`SELECT H.CHR_PURCH_ORG AS org, L.CHR_PO_LINENO AS item, L.CHR_PART_NO AS material, L.CHR_SLOC AS sloc
      FROM dbo.TT_PO_HEADER H INNER JOIN dbo.TT_PO_LINE L ON L.CHR_PO_NO=H.CHR_PO_NO
      WHERE H.CHR_PO_NO=@po AND H.CHR_SUPPLIER_ID=@supplier`);
  const orgs = [...new Set(po.recordset.map(row => clean(row.org)))];
  if (orgs.length !== 1 || !orgs[0] || orgs[0].length > 4)
    throw new StagingOrderValidationError('Purchasing organization PO supplier tidak tersedia atau ambigu di staging');
  const items = order.items.map(item => {
    const candidates = po.recordset.filter(row => Number(row.item) === Number(item.poItem) && clean(row.material) === item.material);
    if (candidates.length !== 1) throw new StagingOrderValidationError(`PO ${item.poNo}/${item.poItem} tidak cocok dengan material ${item.material}`);
    const sloc = clean(candidates[0]!.sloc) || process.env.SAP_SLOC?.trim();
    if (!sloc || sloc.length > 4) throw new StagingOrderValidationError(`SLOC PO ${item.poNo}/${item.poItem} belum tersedia`);
    return { ...item, sloc };
  });
  if (header) {
    if (clean(header.CHR_PONO_R3) !== poNo || clean(header.CHR_PUR_ORG) !== orgs[0]
      || clean(header.CHR_DELIVERY_DATE) !== order.deliveryDate.replaceAll('-', '')
      || clean(header.CHR_DELIVERY_TIME) !== order.arrivalTime.replaceAll(':', '')
      || clean(header.CHR_KUB_KANSI) !== kub || Number(header.INT_NUB_BIN) !== order.bin
      || [header.INT_CYCLE_DAY, header.INT_CYCLE_BIN, header.INT_CYCLE_AFTER].some((n, i) => Number(n) !== order.cycle[i]))
      throw new StagingOrderValidationError('Header Order Sheet staging berbeda dari snapshot ARES; tidak ditimpa');
    const rows = await request().query<Record<string, unknown>>(`SELECT * FROM dbo.TT_PURCHASE_ORDER_L WHERE CHR_PDS_NO=@orderNo ORDER BY INT_PDS_LINENO`);
    if (rows.recordset.length !== items.length || items.some((item, index) => !sameLine(rows.recordset[index]!, item)))
      throw new StagingOrderValidationError('Detail Order Sheet staging berbeda dari snapshot ARES; tidak ditimpa');
    return;
  }
  const orphan = await request().query(`SELECT TOP (1) CHR_PDS_NO FROM dbo.TT_PURCHASE_ORDER_L WITH (UPDLOCK,HOLDLOCK) WHERE CHR_PDS_NO=@orderNo`);
  if (orphan.recordset.length) throw new StagingOrderValidationError('Detail staging sudah ada tanpa header; periksa data sebelum retry');
  const created = stamp(new Date(order.createdAt));
  await request().input('kub', VarChar(1), kub).input('org', VarChar(4), orgs[0])
    .input('day', Int, order.cycle[0]).input('bin', Int, order.cycle[1]).input('after', Int, order.cycle[2]).input('arrival', Int, order.bin)
    .input('deliveryDate', VarChar(8), order.deliveryDate.replaceAll('-', '')).input('deliveryTime', VarChar(6), order.arrivalTime.replaceAll(':', ''))
    .input('po', VarChar(10), poNo).input('date', VarChar(8), created.date).input('time', VarChar(6), created.time).query(`
      INSERT INTO dbo.TT_PURCHASE_ORDER_H
        (CHR_PDS_NO,CHR_KUB_KANSI,CHR_PUR_ORG,CHR_SUPPLIER_ID,INT_CYCLE_DAY,INT_CYCLE_BIN,INT_CYCLE_AFTER,INT_NUB_BIN,
         CHR_DELIVERY_DATE,CHR_DELIVERY_TIME,INT_LAST_DELNO,INT_LAST_PROCSEQ,CHR_PONO_R3,CHR_NUB_PC,
         CHR_CREATE_DATE,CHR_CREATE_TIME,CHR_UPDATE_DATE,CHR_UPDATE_TIME,CHR_ISSUE_DATE)
      VALUES (@orderNo,@kub,@org,@supplier,@day,@bin,@after,@arrival,@deliveryDate,@deliveryTime,0,0,@po,'ARES',@date,@time,@date,@time,@date)
    `);
  for (const item of items) {
    await request().input('line', Int, item.line).input('material', VarChar(18), item.material).input('dash', VarChar(22), item.partNo)
      .input('sloc', VarChar(4), item.sloc).input('qty', Int, item.qty).input('uom', VarChar(3), item.uom).input('back', VarChar(5), item.backNo)
      .input('boxes', Int, item.boxes).input('perBox', Int, item.qtyPerBox).input('po', VarChar(10), item.poNo).input('poItem', VarChar(5), item.poItem)
      .input('date', VarChar(8), created.date).input('time', VarChar(6), created.time).query(`
        INSERT INTO dbo.TT_PURCHASE_ORDER_L
          (CHR_PDS_NO,CHR_PDSSEQ,INT_PDS_LINENO,CHR_PART_NO,CHR_PART_NO2,CHR_SLOC,INT_SUR_QTY,CHR_SUR_UNIT,CHR_BACK_NO,
           INT_QTYBOX,INT_QTYPERBOX,INT_OUTSTAND_QTY,CHR_PONO_R3,CHR_PONO_LINE_R3,CHR_CREATE_DATE,CHR_CREATE_TIME,CHR_UPDATE_DATE,CHR_UPDATE_TIME)
        VALUES (@orderNo,'0',@line,@material,@dash,@sloc,@qty,@uom,@back,@boxes,@perBox,@qty,@po,@poItem,@date,@time,@date,@time)
      `);
  }
}

function sameLine(row: Record<string, unknown>, item: SapOrderPayload['items'][number] & { sloc: string }): boolean {
  return Number(row.INT_PDS_LINENO) === item.line && clean(row.CHR_PART_NO) === item.material
    && clean(row.CHR_PART_NO2) === item.partNo && clean(row.CHR_SLOC) === item.sloc && Number(row.INT_SUR_QTY) === item.qty
    && clean(row.CHR_SUR_UNIT) === item.uom && clean(row.CHR_BACK_NO) === item.backNo
    && Number(row.INT_QTYBOX) === item.boxes && Number(row.INT_QTYPERBOX) === item.qtyPerBox
    && clean(row.CHR_PONO_R3) === item.poNo && clean(row.CHR_PONO_LINE_R3) === item.poItem;
}

export async function stageSapOrder(staging: StagingDbService, payload: unknown, cancelled = false): Promise<void> {
  const tx = new SqlTransaction(await staging.connect());
  await tx.begin(ISOLATION_LEVEL.SERIALIZABLE);
  try {
    await writeSapOrder(tx, payload, cancelled);
    await tx.commit();
  } catch (error) {
    await tx.rollback().catch(() => undefined);
    throw error;
  }
}
