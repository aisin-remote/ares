import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Database, Transaction } from './client';
import { picklistHeaders, picklistLines, receiptHeaders, receiptLines } from './schema/index';

/**
 * Pcs yang sudah dipesan ARES per PO item (F-19): semua Order Sheet yang
 * tidak batal, termasuk yang sudah diterima. Per line dihitung, berurutan:
 * pcs diterima pada receipt CLOSED, 0 bila penerimaannya sudah ditutup tanpa
 * part itu, BOX_SHIPPED bila belum diterima, lalu qty order. Kekurangan kirim
 * maupun terima ada di Order Sheet recovery,
 * jadi tidak dobel. Dipakai API (validasi) dan web (tampilan sisa) supaya
 * angkanya sama.
 */
export async function poItemUsage(db: Database | Transaction, poNos: readonly string[]) {
  if (poNos.length === 0) return new Map<string, number>();
  const received = db
    .select({
      picklistLineId: receiptLines.picklistLineId,
      pcs: sql<number>`sum(${receiptLines.pcsReceived})`.as('RECEIVED_PCS'),
    })
    .from(receiptLines)
    .innerJoin(receiptHeaders, eq(receiptLines.receiptId, receiptHeaders.id))
    .innerJoin(picklistLines, eq(receiptLines.picklistLineId, picklistLines.id))
    .where(and(eq(receiptHeaders.status, 'CLOSED'), inArray(picklistLines.sapPoNo, [...poNos])))
    .groupBy(receiptLines.picklistLineId)
    .as('received');
  // Part yang tidak datang sama sekali tidak punya baris receipt. Claim bisa
  // diterima bertahap tanpa recovery, jadi sisanya tetap terhitung dipesan.
  const nihil = sql`case when ${picklistHeaders.type} <> 'CLAIM' and ${picklistHeaders.status} in ('PARTIAL', 'COMPLETE', 'RECOVERED') then 0 end`;
  const rows = await db
    .select({
      sapPoNo: picklistLines.sapPoNo,
      sapPoItem: picklistLines.sapPoItem,
      pcs: sql<number>`coalesce(sum(coalesce(${received.pcs}, ${nihil}, ${picklistLines.boxShipped} * ${picklistLines.qtyPerBox}, ${picklistLines.pcs})), 0)`,
    })
    .from(picklistLines)
    .innerJoin(picklistHeaders, eq(picklistLines.picklistId, picklistHeaders.id))
    .leftJoin(received, eq(received.picklistLineId, picklistLines.id))
    .where(and(ne(picklistHeaders.status, 'CANCELLED'), inArray(picklistLines.sapPoNo, [...poNos])))
    .groupBy(picklistLines.sapPoNo, picklistLines.sapPoItem);
  return new Map(rows.map((r) => [`${r.sapPoNo}:${r.sapPoItem}`, Number(r.pcs)]));
}
