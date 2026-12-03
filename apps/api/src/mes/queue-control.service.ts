import { plantScope, type PlantActor } from '../auth/plant-scope';
import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  and,
  consumptions,
  eq,
  orderQueues,
  queueAdjustments,
  sql,
  stockMutations,
  parts,
  vendorParts,
  vendors,
  type Database,
  type Transaction,
} from '@ares/db';
import type { QueueAddPartInput, QueueAdjustmentInput, QueueHoldInput } from '@ares/contracts';
import {
  applyQueueAdjustment,
  planConsumptionReversal,
  QueueControlError,
  setQueueKanbanQuantity,
} from '@ares/domain';
import { writeAudit } from '../common/audit';
import { InjectDb } from '../db/db.module';
import { closedCutoffs } from '../common/closed-cutoffs';

export type QueueActor = PlantActor;

@Injectable()
export class QueueControlService {
  constructor(@InjectDb() private readonly db: Database) {}

  private async checkPlant(tx: Transaction, vendorPartId: number, actor: QueueActor) {
    const scope = plantScope(actor);
    const [vendor] = await tx.select({ plantId: vendors.plantId }).from(vendorParts)
      .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id))
      .where(and(eq(vendorParts.id, vendorPartId), scope == null ? undefined : eq(vendors.plantId, scope)));
    if (vendor?.plantId == null) throw new NotFoundException('Antrean supplier tidak ditemukan');
    return vendor.plantId;
  }

  async adjust(id: number, input: QueueAdjustmentInput, actor: QueueActor) {
    return this.db.transaction(async (tx) => {
      const [queue] = await tx.select().from(orderQueues)
        .where(eq(orderQueues.id, id)).for('update');
      if (!queue) throw new NotFoundException('Antrean tidak ditemukan');
      await this.checkPlant(tx, queue.vendorPartId, actor);
      if (queue.status !== 'OPEN') throw new ConflictException('Antrean sudah dicutoff');
      const [vendorPart] = await tx
        .select({ qtyPerBox: vendorParts.qtyPerBox })
        .from(vendorParts)
        .where(eq(vendorParts.id, queue.vendorPartId))
        .limit(1);
      if (!vendorPart) throw new NotFoundException('Part supplier antrean tidak ditemukan');
      let plan: ReturnType<typeof setQueueKanbanQuantity>;
      try {
        plan = setQueueKanbanQuantity({
          queuePcs: queue.pcs,
          carryOverPcs: queue.carryOverPcs,
          qtyPerKanban: vendorPart.qtyPerBox,
          kanban: input.kanban,
        });
      } catch (error) {
        if (error instanceof QueueControlError) throw new UnprocessableEntityException(error.message);
        throw error;
      }
      await tx
        .update(orderQueues)
        .set({ pcs: plan.pcs, carryOverPcs: plan.carryOverPcs })
        .where(eq(orderQueues.id, id));
      const adjustmentId = (await tx.insert(queueAdjustments).values({
        queueId: id,
        deltaPcs: plan.deltaPcs,
        reason: input.reason,
        userId: actor.userId,
      }).$returningId())[0]!.id;
      await writeAudit(tx, 'TT_ORDER_QUEUE', id, 'ADJUST', actor.userId,
        { pcs: queue.pcs, carryOverPcs: queue.carryOverPcs, hold: queue.hold, status: queue.status },
        {
          pcs: plan.pcs,
          carryOverPcs: plan.carryOverPcs,
          kanban: plan.kanban,
          qtyPerKanban: vendorPart.qtyPerBox,
          hold: queue.hold,
          status: queue.status,
          deltaPcs: plan.deltaPcs,
          reason: input.reason,
          adjustmentId,
        });
      return { id, ...plan, adjustmentId };
    });
  }

  /**
   * F-13: tambah part lain milik supplier yang sama ke antrean cutoff yang sedang
   * disiapkan. Hanya cutoff yang masih punya antrean OPEN dan belum terbit —
   * part baru ikut satu Order Sheet supplier itu (6.1.5).
   */
  async addPart(input: QueueAddPartInput, actor: QueueActor) {
    const cutoffAt = new Date(input.cutoffAt);
    return this.db.transaction(async (tx) => {
      const [vendorPart] = await tx
        .select({
          id: vendorParts.id,
          vendorId: vendorParts.vendorId,
          qtyPerBox: vendorParts.qtyPerBox,
          active: vendorParts.isActive,
          partActive: parts.isActive,
          plantId: vendors.plantId,
        })
        .from(vendorParts)
        .innerJoin(parts, eq(vendorParts.partId, parts.id))
        .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id))
        .where(eq(vendorParts.id, input.vendorPartId))
        .limit(1);
      if (!vendorPart || (actor.role !== 'admin' && vendorPart.plantId !== actor.plantId)) throw new NotFoundException('Part supplier tidak ditemukan');
      if (!vendorPart.active || !vendorPart.partActive) throw new ConflictException('Part supplier tidak aktif');

      // Kunci supplier: penerbitan Order Sheet mengunci baris yang sama.
      const closed = await closedCutoffs(tx, vendorPart.vendorId, cutoffAt);
      if (closed.has(cutoffAt.getTime())) throw new ConflictException('Order Sheet cutoff ini sudah terbit');
      const [open] = await tx
        .select({ id: orderQueues.id })
        .from(orderQueues)
        .innerJoin(vendorParts, eq(orderQueues.vendorPartId, vendorParts.id))
        .where(and(
          eq(vendorParts.vendorId, vendorPart.vendorId),
          eq(orderQueues.cutoffAt, cutoffAt),
          eq(orderQueues.status, 'OPEN'),
        ))
        .limit(1);
      if (!open) throw new NotFoundException('Antrean supplier pada cutoff ini tidak ditemukan');
      const [existing] = await tx
        .select({ id: orderQueues.id })
        .from(orderQueues)
        .where(and(eq(orderQueues.vendorPartId, vendorPart.id), eq(orderQueues.cutoffAt, cutoffAt)))
        .limit(1);
      if (existing) throw new ConflictException('Part sudah ada di antrean cutoff ini; ubah qty ordernya');

      let plan: ReturnType<typeof setQueueKanbanQuantity>;
      try {
        plan = setQueueKanbanQuantity({
          queuePcs: 0,
          carryOverPcs: 0,
          qtyPerKanban: vendorPart.qtyPerBox,
          kanban: input.kanban,
        });
      } catch (error) {
        if (error instanceof QueueControlError) throw new UnprocessableEntityException(error.message);
        throw error;
      }
      const id = (await tx.insert(orderQueues).values({
        vendorPartId: vendorPart.id,
        cutoffAt,
        pcs: plan.pcs,
      }).$returningId())[0]!.id;
      const adjustmentId = (await tx.insert(queueAdjustments).values({
        queueId: id,
        deltaPcs: plan.deltaPcs,
        reason: `TAMBAH: ${input.reason}`.slice(0, 255),
        userId: actor.userId,
      }).$returningId())[0]!.id;
      await writeAudit(tx, 'TT_ORDER_QUEUE', id, 'ADD_PART', actor.userId, null, {
        vendorPartId: vendorPart.id,
        cutoffAt,
        pcs: plan.pcs,
        kanban: plan.kanban,
        qtyPerKanban: vendorPart.qtyPerBox,
        reason: input.reason,
        adjustmentId,
      });
      return { id, ...plan, adjustmentId };
    });
  }

  async setHold(id: number, input: QueueHoldInput, actor: QueueActor) {
    return this.db.transaction(async (tx) => {
      const [queue] = await tx.select().from(orderQueues)
        .where(eq(orderQueues.id, id)).for('update');
      if (!queue) throw new NotFoundException('Antrean tidak ditemukan');
      await this.checkPlant(tx, queue.vendorPartId, actor);
      if (queue.status !== 'OPEN') throw new ConflictException('Antrean sudah dicutoff');
      if (queue.hold === input.hold) throw new ConflictException(input.hold ? 'Antrean sudah ditahan' : 'Antrean sudah dilepas');
      await tx.update(orderQueues).set({ hold: input.hold }).where(eq(orderQueues.id, id));
      const adjustmentId = (await tx.insert(queueAdjustments).values({
        queueId: id,
        deltaPcs: 0,
        reason: `${input.hold ? 'HOLD' : 'RELEASE'}: ${input.reason}`,
        userId: actor.userId,
      }).$returningId())[0]!.id;
      const action = input.hold ? 'HOLD' : 'RELEASE';
      await writeAudit(tx, 'TT_ORDER_QUEUE', id, action, actor.userId,
        { pcs: queue.pcs, hold: queue.hold, status: queue.status },
        { pcs: queue.pcs, hold: input.hold, status: queue.status, reason: input.reason, adjustmentId });
      return { id, hold: input.hold, adjustmentId };
    });
  }

  /** F-15: balik seluruh komponen dari satu record produksi, tetap append-only. */
  async reverseConsumption(id: number, reason: string, actor: QueueActor) {
    return this.db.transaction(async (tx) => {
      const [seed] = await tx.select().from(consumptions)
        .where(eq(consumptions.id, id)).for('update');
      if (!seed || seed.qty <= 0) throw new NotFoundException('Konsumsi asal tidak ditemukan');

      const existingReversal = await tx.select({ id: consumptions.id }).from(consumptions).where(and(
        eq(consumptions.sourceRecordKey, seed.sourceRecordKey),
        sql`${consumptions.qty} < 0`,
      )).limit(1);
      if (existingReversal[0]) throw new ConflictException('Konsumsi ini sudah dibatalkan');

      const rows = await tx.select({
        id: consumptions.id,
        sourceKey: consumptions.sourceKey,
        parentPartId: consumptions.parentPartId,
        componentPartId: consumptions.componentPartId,
        qty: consumptions.qty,
        line: consumptions.line,
        queueId: consumptions.queueId,
        queuePcs: orderQueues.pcs,
        queueStatus: orderQueues.status,
        vendorPartId: orderQueues.vendorPartId,
      }).from(consumptions)
        .innerJoin(orderQueues, eq(consumptions.queueId, orderQueues.id))
        .where(and(eq(consumptions.sourceRecordKey, seed.sourceRecordKey), sql`${consumptions.qty} > 0`))
        .for('update');

      for (const row of rows) await this.checkPlant(tx, row.vendorPartId, actor);
      let plan: ReturnType<typeof planConsumptionReversal>;
      try {
        plan = planConsumptionReversal(rows.map((row) => ({
          consumptionId: row.id,
          qty: row.qty,
          queueStatus: row.queueStatus,
        })));
      } catch (error) {
        if (error instanceof QueueControlError) throw new ConflictException(error.message);
        throw error;
      }
      const planById = new Map(plan.map((item) => [item.consumptionId, item]));
      const now = new Date();
      const reversalIds: number[] = [];
      for (const row of rows) {
        const item = planById.get(row.id)!;
        let queuePcs: number;
        try {
          queuePcs = applyQueueAdjustment(row.queuePcs, item.queueDeltaPcs);
        } catch (error) {
          if (error instanceof QueueControlError) {
            throw new ConflictException(`${error.message} untuk antrean ${row.queueId}`);
          }
          throw error;
        }
        await tx.update(orderQueues).set({ pcs: queuePcs }).where(eq(orderQueues.id, row.queueId));
        const reversalId = (await tx.insert(consumptions).values({
          sourceKey: `${row.sourceKey}:REV`,
          sourceRecordKey: seed.sourceRecordKey,
          parentPartId: row.parentPartId,
          componentPartId: row.componentPartId,
          qty: item.queueDeltaPcs,
          line: row.line,
          occurredAt: now,
          queueId: row.queueId,
        }).$returningId())[0]!.id;
        reversalIds.push(reversalId);
        const [originalStock] = await tx.select({ sloc: stockMutations.sloc, plantId: stockMutations.plantId }).from(stockMutations)
          .where(and(eq(stockMutations.refTable, 'TT_CONSUMPTION'), eq(stockMutations.refId, row.id))).limit(1);
        await tx.insert(stockMutations).values({
          plantId: originalStock?.plantId ?? await this.checkPlant(tx, row.vendorPartId, actor),
          partId: row.componentPartId,
          sloc: originalStock?.sloc ?? process.env.SAP_SLOC ?? 'WH00',
          deltaPcs: item.stockDeltaPcs,
          type: 'CONSUMPTION',
          refTable: 'TT_CONSUMPTION',
          refId: reversalId,
          note: `Pembatalan ${seed.sourceRecordKey}: ${reason}`.slice(0, 255),
          userId: actor.userId,
          occurredAt: now,
        });
        await tx.insert(queueAdjustments).values({
          queueId: row.queueId,
          deltaPcs: item.queueDeltaPcs,
          reason: `Pembatalan ${seed.sourceRecordKey}: ${reason}`.slice(0, 255),
          userId: actor.userId,
        });
      }
      await writeAudit(tx, 'TT_CONSUMPTION', seed.id, 'REVERSE', actor.userId,
        { sourceRecordKey: seed.sourceRecordKey, consumptions: rows.map((row) => ({ id: row.id, qty: row.qty, queueId: row.queueId })) },
        { reason, reversalIds });
      return { sourceRecordKey: seed.sourceRecordKey, reversed: rows.length, reversalIds };
    });
  }
}
