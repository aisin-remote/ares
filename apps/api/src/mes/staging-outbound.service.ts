import { ConflictException, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { and, asc, count, consumptions, eq, holidays, inArray, mesCursors, mesFailures, orderQueues,
  parts, sql, stockMutations, vendorCutoffs, vendorParts, vendors, type Database } from '@ares/db';
import { assignCutoff, samePoUnit } from '@ares/domain';
import { InjectDb } from '../db/db.module';
import { closedCutoffs } from '../common/closed-cutoffs';
import { SapOutboundGateway, normalizeOutbound, type SapOutboundRow } from '../sap/sap-outbound.gateway';
import { StagingMasterService } from '../sap/staging-master.service';
import { readStagingConfig } from '../sap/staging.config';

@Injectable()
export class StagingOutboundService {
  constructor(@InjectDb() private readonly db: Database, private readonly gateway: SapOutboundGateway,
    private readonly master: StagingMasterService) {}

  get source() {
    const env = readStagingConfig();
    return `SAPGM:${createHash('sha256').update(`${env.STAGING_HOST}/${env.STAGING_DATABASE}`).digest('hex').slice(0, 16)}`;
  }

  async status() {
    const [[cursor], [failures], [processed]] = await Promise.all([
      this.db.select().from(mesCursors).where(eq(mesCursors.source, this.source)),
      this.db.select({ n: count() }).from(mesFailures).where(sql`${mesFailures.sourceKey} like ${`${this.source}:%`}`),
      this.db.select({ n: count() }).from(consumptions).where(and(sql`${consumptions.sourceKey} like ${`${this.source}:%`}`, sql`${consumptions.qty} > 0`)),
    ]);
    return { cursor: cursor?.cursor ? String((JSON.parse(cursor.cursor) as { after: number }).after) : null, syncedAt: cursor?.syncedAt ?? null,
      failures: Number(failures?.n ?? 0), processed: Number(processed?.n ?? 0) };
  }

  /**
   * Cursor selalu maju setelah satu halaman diproses. Baris yang gagal sudah tersimpan di
   * TT_MES_FAILURE dan dicoba lagi tiap putaran, bergilir dari yang paling lama, jadi satu
   * part tanpa master tidak menahan konsumsi part lain. SOURCE_KEY unik mencegah qty ganda.
   */
  async sync(limit = 100) {
    if (!readStagingConfig().STAGING_PULL_ENABLED) throw new ConflictException('Penarikan outbound staging dinonaktifkan.');
    const from = process.env.STAGING_OUTBOUND_FROM || new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
    await this.db.insert(mesCursors).values({ source: this.source, cursor: JSON.stringify({ from, after: 0 }) })
      .onDuplicateKeyUpdate({ set: { source: this.source } });
    const [saved] = await this.db.select().from(mesCursors).where(eq(mesCursors.source, this.source));
    const cursor = JSON.parse(saved!.cursor!) as { from: string; after: number };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cursor.from) || !Number.isSafeInteger(cursor.after) || cursor.after < 0)
      throw new Error('Cursor outbound staging tidak valid.');
    const size = Math.min(Math.max(limit, 1), 500);
    const pending = await this.db.select({ key: mesFailures.sourceKey, recordId: mesFailures.recordId }).from(mesFailures)
      .where(sql`${mesFailures.sourceKey} like ${`${this.source}:%`}`)
      .orderBy(asc(mesFailures.updatedAt), asc(mesFailures.id)).limit(size);
    const retried = await this.gateway.readItems(pending.map(row => Number(row.recordId.split('/')[1])));
    const page = await this.gateway.read(cursor.after, cursor.from, size);
    const rows = [...retried, ...page];
    let created = 0;
    let duplicates = 0;
    const failures: Array<{ id: string; error: string }> = [];
    for (const row of rows) {
      const key = `${this.source}:${row.document}:${row.item}`;
      try {
        const outcome = await this.ingest(row, key);
        if (outcome === 'CREATED') created++; else duplicates++;
        await this.db.delete(mesFailures).where(eq(mesFailures.sourceKey, key));
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Data dari SAP gagal diproses.';
        failures.push({ id: `${row.document}/${row.item}`, error: message });
        const date = /^\d{8}$/.test(row.date?.trim() ?? '') ? `${row.date.trim().slice(0, 4)}-${row.date.trim().slice(4, 6)}-${row.date.trim().slice(6, 8)}T00:00:00+07:00` : '';
        const time = new Date(date).getTime();
        // Di luar rentang TIMESTAMP MySQL (mis. 99991231) catatan gagalnya sendiri ikut ditolak.
        const occurredAt = time > 0 && time < 2 ** 31 * 1000 ? new Date(time) : new Date();
        await this.db.insert(mesFailures).values({ sourceKey: key, recordId: `${row.document}/${row.item}`,
          partNo: (row.material ?? '').trim().slice(0, 64), qty: Number.isSafeInteger(row.quantity) && row.quantity <= 2_147_483_647 ? row.quantity : 0,
          line: `${row.fromSloc?.trim()}>${row.toSloc?.trim()}`.slice(0, 32),
          occurredAt, error: message.slice(0, 1000) })
          .onDuplicateKeyUpdate({ set: { error: message.slice(0, 1000), updatedAt: new Date() } });
      }
    }
    const found = new Set(retried.map(row => `${this.source}:${row.document}:${row.item}`));
    const missing = pending.filter(row => !found.has(row.key)).map(row => row.key);
    if (missing.length) await this.db.update(mesFailures).set({
      error: 'Transaksi ini sudah tidak ada di SAP, jadi pemakaiannya tidak tercatat di ARES.', updatedAt: new Date(),
    }).where(inArray(mesFailures.sourceKey, missing));
    await this.db.update(mesCursors).set({
      cursor: JSON.stringify({ from: cursor.from, after: Number(page.at(-1)?.item ?? cursor.after) }), syncedAt: new Date(), updatedAt: new Date(),
    }).where(eq(mesCursors.source, this.source));
    return { fetched: rows.length, created, duplicates, failures };
  }

  async ingest(raw: SapOutboundRow, key = `${this.source}:${raw.document}:${raw.item}`) {
    const row = normalizeOutbound(raw);
    const line = `${row.plant}:${row.fromSloc}>${row.toSloc}`;
    const [existing] = await this.db.select({ qty: consumptions.qty, line: consumptions.line, material: parts.sapMaterialNo })
      .from(consumptions).innerJoin(parts, eq(parts.id, consumptions.componentPartId)).where(eq(consumptions.sourceKey, key));
    if (existing) {
      if (existing.qty !== row.quantity || existing.line !== line || existing.material !== row.material)
        throw new Error('Qty atau part transaksi ini diubah di SAP setelah tercatat di ARES. Hubungi admin ARES untuk mengoreksinya.');
      return 'DUPLICATE' as const;
    }
    const pairId = await this.master.prepareOutboundReferences(row.supplierCode, row.material);
    return this.db.transaction(async tx => {
      const [pair] = await tx.select({ id: vendorParts.id, partId: parts.id, vendorId: vendors.id, plantId: vendors.plantId,
        uom: parts.uom, supplier: vendors.sapVendorNo, active: vendorParts.isActive, partActive: parts.isActive, vendorActive: vendors.isActive })
        .from(vendorParts).innerJoin(parts, eq(parts.id, vendorParts.partId)).innerJoin(vendors, eq(vendors.id, vendorParts.vendorId))
        .where(eq(vendorParts.id, pairId));
      if (!pair || !pair.active || !pair.partActive || !pair.vendorActive) throw new Error(`Part ${row.material} atau suppliernya belum aktif di Master Data.`);
      if (!pair.plantId) throw new Error(`Supplier ${pair.supplier}: lengkapi pabrik di menu Supplier.`);
      if (!samePoUnit(row.uom, pair.uom)) throw new Error(`Satuan di SAP (${row.uom}) berbeda dengan satuan di master Part (${pair.uom}).`);
      const closed = await closedCutoffs(tx, pair.vendorId, row.occurredAt);
      const [duplicate] = await tx.select({ id: consumptions.id }).from(consumptions).where(eq(consumptions.sourceKey, key)).for('update');
      if (duplicate) return 'DUPLICATE' as const;
      const [schedules, holidayRows] = await Promise.all([
        tx.select().from(vendorCutoffs).where(and(eq(vendorCutoffs.vendorId, pair.vendorId), eq(vendorCutoffs.isActive, true))),
        tx.select({ date: holidays.date }).from(holidays).where(eq(holidays.isActive, true)),
      ]);
      const cutoff = assignCutoff(row.occurredAt, schedules, holidayRows.map(h => h.date), closed);
      if (!cutoff) throw new Error(`Supplier ${pair.supplier}: lengkapi jadwal Cutoff Supplier.`);
      await tx.insert(orderQueues).values({ vendorPartId: pair.id, cutoffAt: cutoff.cutoffAt, pcs: row.quantity })
        .onDuplicateKeyUpdate({ set: { pcs: sql`${orderQueues.pcs} + ${row.quantity}`, updatedAt: new Date() } });
      const [queue] = await tx.select({ id: orderQueues.id }).from(orderQueues)
        .where(and(eq(orderQueues.vendorPartId, pair.id), eq(orderQueues.cutoffAt, cutoff.cutoffAt)));
      const [consumption] = await tx.insert(consumptions).values({ sourceKey: key, sourceRecordKey: key,
        parentPartId: pair.partId, componentPartId: pair.partId, qty: row.quantity, line,
        occurredAt: row.occurredAt, queueId: queue!.id }).$returningId();
      await tx.insert(stockMutations).values({ plantId: pair.plantId, partId: pair.partId, sloc: row.fromSloc,
        deltaPcs: -row.quantity, type: 'CONSUMPTION', refTable: 'TT_CONSUMPTION', refId: consumption!.id,
        note: `Staging GM ${row.document}/${row.item} ${row.fromSloc}>${row.toSloc}`, occurredAt: row.occurredAt });
      return 'CREATED' as const;
    });
  }
}
