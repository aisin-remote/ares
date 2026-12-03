import { readStagingConfig } from './staging.config';
import { ConflictException } from '@nestjs/common';
import { z } from 'zod';
import { and, asc, eq, parts, picklistHeaders, picklistLines, sapOutbox, vendorParts, vendors, type Transaction } from '@ares/db';
import { orderSheetDisplayNo } from '@ares/domain';

const text = (max: number) => z.string().trim().min(1).max(max).regex(/^[\x20-\x7e]+$/);
const quantity = z.number().int().positive().max(2147483647);
export const sapOrderSchema = z.object({
  orderNo: text(15), supplier: text(8), deliveryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  arrivalTime: z.string().regex(/^\d{2}:\d{2}:\d{2}$/), createdAt: z.string().datetime(),
  cycle: z.tuple([quantity.max(32767), quantity.max(32767), z.number().int().min(0).max(32767)]),
  bin: quantity.max(32767),
  items: z.array(z.object({
    line: quantity, material: text(18), partNo: text(22), uom: text(3), backNo: z.string().trim().max(5),
    qty: quantity, boxes: z.number().int().min(0).max(2147483647), qtyPerBox: quantity,
    poNo: text(10), poItem: z.string().regex(/^\d{5}$/),
  })).min(1),
}).superRefine((order, ctx) => {
  if (new Set(order.items.map(item => item.poNo)).size !== 1)
    ctx.addIssue({ code: 'custom', message: 'Satu Order Sheet harus memakai satu nomor PO' });
});
export type SapOrderPayload = z.infer<typeof sapOrderSchema>;

export class StagingOrderValidationError extends Error {}

export function validateSapOrder(payload: unknown, requireKub = true): string[] {
  const parsed = sapOrderSchema.safeParse(payload);
  const errors = parsed.success ? [] : parsed.error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`);
  if (requireKub && !/^[\x21-\x7e]$/.test(readStagingConfig().STAGING_ORDER_KUB_KANSI)) errors.push('Isi STAGING_ORDER_KUB_KANSI dengan satu karakter sesuai ketentuan tim SAP');
  return errors;
}

/** Snapshot dan outbox ikut commit/rollback bersama order, tanpa koneksi SQL Server. */
export async function recordSapOrder(tx: Transaction, id: number, cancelled = false): Promise<void> {
  const [header] = await tx.select({
    publicId: picklistHeaders.publicId, no: picklistHeaders.picklistNo, revision: picklistHeaders.revision,
    plantId: picklistHeaders.plantId, type: picklistHeaders.type, supplier: vendors.sapVendorNo,
    deliveryDate: picklistHeaders.deliveryDate, arrivalTime: picklistHeaders.arrivalTime,
    cycle: vendors.deliveryCycle, bin: picklistHeaders.cycle, createdAt: picklistHeaders.createdAt,
  }).from(picklistHeaders).innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id)).where(eq(picklistHeaders.id, id));
  if (!header || header.type === 'CLAIM') return;
  const [original] = await tx.select().from(sapOutbox).where(and(
    eq(sapOutbox.sourceTable, 'TT_PICKLIST_H'), eq(sapOutbox.sourceId, id), eq(sapOutbox.docType, 'ORDER'),
  )).for('update');
  if (!cancelled && original) return;
  if (cancelled) {
    const [existing] = await tx.select({ id: sapOutbox.id }).from(sapOutbox).where(and(
      eq(sapOutbox.sourceTable, 'TT_PICKLIST_H'), eq(sapOutbox.sourceId, id), eq(sapOutbox.docType, 'ORDER_CANCEL'),
    )).for('update');
    if (existing) return;
  }
  if (cancelled && original?.status === 'PROCESSING')
    throw new ConflictException('Order sedang dikirim ke staging. Coba batalkan kembali setelah proses selesai.');
  const lines = await tx.select({
    material: parts.sapMaterialNo, partNo: parts.partNo, uom: parts.uom, backNo: vendorParts.backNo,
    qty: picklistLines.pcs, boxes: picklistLines.boxOrdered, qtyPerBox: picklistLines.qtyPerBox,
    usesKanban: picklistLines.usesKanban, poNo: picklistLines.sapPoNo, poItem: picklistLines.sapPoItem,
  }).from(picklistLines).innerJoin(vendorParts, eq(picklistLines.vendorPartId, vendorParts.id))
    .innerJoin(parts, eq(vendorParts.partId, parts.id)).where(eq(picklistLines.picklistId, id)).orderBy(asc(picklistLines.id));
  const cycle = header.cycle ? header.cycle.trim().split(/[-/,]/).map(Number) : [1, 1, 0];
  const payload = cancelled && original ? original.payload : {
    orderNo: orderSheetDisplayNo(header.no, header.revision), supplier: header.supplier,
    deliveryDate: header.deliveryDate, arrivalTime: header.arrivalTime, cycle, bin: header.bin,
    createdAt: header.createdAt.toISOString(),
    items: lines.map((line, index) => ({ ...line, line: index + 1,
      boxes: line.usesKanban ? line.boxes : 0, poItem: String(Number(line.poItem)).padStart(5, '0') })),
  };
  if (cancelled && original && ['PENDING', 'HELD', 'FAILED'].includes(original.status)) {
    await tx.update(sapOutbox).set({ status: 'SKIPPED', lastError: 'Order dibatalkan sebelum pengiriman selesai', nextAttemptAt: null })
      .where(eq(sapOutbox.id, original.id));
  }
  const errors = validateSapOrder(payload, !cancelled);
  await tx.insert(sapOutbox).values({
    plantId: header.plantId, sourceTable: 'TT_PICKLIST_H', sourceId: id,
    docType: cancelled ? 'ORDER_CANCEL' : 'ORDER', movementType: null,
    idempotencyKey: `ARES:ORDER:${header.publicId}${cancelled ? ':CANCEL' : ''}`, payload,
    status: errors.length ? 'HELD' : 'PENDING', lastError: errors.length ? `Validasi order: ${errors.join('; ')}`.slice(0, 1000) : null,
    occurredAt: new Date(),
  });
}
