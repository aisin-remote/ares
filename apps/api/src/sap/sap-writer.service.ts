import { StagingOrderValidationError } from './sap-order-outbox';
import { StagingGrValidationError } from './sap-gr.gateway';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, inArray, lt, lte, or, isNull, isNotNull, sapOutbox, receiptHeaders, type Database } from '@ares/db';
import { readStagingGrResult } from '@ares/domain';
import { InjectDb } from '../db/db.module';
import { SAP_GATEWAY, type SapGateway } from './sap.gateway';

const MAX_ATTEMPTS = 8;
const PROCESSING_TIMEOUT_MS = 10 * 60_000;

/** 30 detik, 1 menit, 2 menit, ... maksimal 30 menit. */
function retryDelayMs(attempt: number): number {
  return Math.min(30 * 60_000, 30_000 * 2 ** Math.max(0, attempt - 1));
}

/** Mengirim antrean outbox melalui gateway yang dipilih dengan SAP_GATEWAY. */
@Injectable()
export class SapWriterService {
  private readonly logger = new Logger(SapWriterService.name);

  constructor(
    @InjectDb() private readonly db: Database,
    @Inject(SAP_GATEWAY) private readonly gateway: SapGateway,
  ) {}

  get aktif(): boolean {
    return this.gateway.enabled;
  }

  get mode(): SapGateway['mode'] {
    return this.gateway.mode;
  }

  async flush(ids?: number[], plantId?: number): Promise<{ terkirim: number; gagal: number; dilewati: number }> {
    const now = new Date();
    await this.db.update(sapOutbox).set({
      status: 'PENDING',
      nextAttemptAt: now,
      lastError: 'Proses sebelumnya terhenti; dokumen dijadwalkan ulang secara aman',
    }).where(and(
      eq(sapOutbox.status, 'PROCESSING'),
      lt(sapOutbox.lastAttemptAt, new Date(now.getTime() - PROCESSING_TIMEOUT_MS)),
      plantId ? eq(sapOutbox.plantId, plantId) : undefined,
    ));

    const antre = await this.db
      .select({ id: sapOutbox.id, sourceId: sapOutbox.sourceId, sourceTable: sapOutbox.sourceTable, docType: sapOutbox.docType })
      .from(sapOutbox)
      .where(and(eq(sapOutbox.status, 'PENDING'), lt(sapOutbox.attempts, MAX_ATTEMPTS),
        this.gateway.supportedDocTypes ? inArray(sapOutbox.docType, [...this.gateway.supportedDocTypes]) : undefined,
        or(isNull(sapOutbox.nextAttemptAt), lte(sapOutbox.nextAttemptAt, now)),
        ids ? inArray(sapOutbox.id, ids) : undefined,
        plantId ? eq(sapOutbox.plantId, plantId) : undefined))
      .orderBy(asc(sapOutbox.occurredAt))
      .limit(100);

    if (antre.length === 0) return { terkirim: 0, gagal: 0, dilewati: 0 };
    if (!this.aktif) {
      this.logger.debug(`${antre.length} dokumen menunggu; gateway ${this.mode} belum aktif`);
      return { terkirim: 0, gagal: 0, dilewati: antre.length };
    }

    let terkirim = 0;
    let gagal = 0;
    let dilewati = 0;
    for (const candidate of antre) {
      /* Klaim cepat di MySQL, lalu tutup transaksi sebelum menyentuh jaringan. */
      const row = await this.db.transaction(async (tx) => {
        const [receipt] = candidate.docType === 'GR' && candidate.sourceTable === 'TT_RECEIPT_H'
          ? await tx.select({ status: receiptHeaders.status, confirmedAt: receiptHeaders.confirmedAt }).from(receiptHeaders)
            .where(eq(receiptHeaders.id, candidate.sourceId)).for('update') : [];
        const [row] = await tx.select().from(sapOutbox)
          .where(eq(sapOutbox.id, candidate.id)).for('update');
        if (!row || row.status !== 'PENDING' || row.attempts >= MAX_ATTEMPTS) return null;
        if (row.nextAttemptAt && row.nextAttemptAt > new Date()) return null;
        if (row.docType === 'GR' && (!receipt || receipt.status !== 'CLOSED' || !receipt.confirmedAt)) {
          await tx.update(sapOutbox).set({ status: 'HELD', nextAttemptAt: null,
            lastError: 'Penerimaan belum dikonfirmasi atau sudah dibatalkan' }).where(eq(sapOutbox.id, row.id));
          return null;
        }
        const claimed = { ...row, status: 'PROCESSING' as const, attempts: row.attempts + 1 };
        await tx.update(sapOutbox).set({
          status: 'PROCESSING',
          attempts: claimed.attempts,
          lastAttemptAt: new Date(),
          nextAttemptAt: null,
        }).where(eq(sapOutbox.id, row.id));
        return claimed;
      });
      if (!row) {
        dilewati += 1;
        continue;
      }

      try {
        const result = await this.gateway.send(row);
        const finishedAt = new Date();
        await this.db.update(sapOutbox).set(result.status === 'POSTED' ? {
          status: 'POSTED',
          stagedAt: finishedAt,
          postedAt: finishedAt,
          sentAt: finishedAt,
          sapDocNumber: result.sapDocNumber,
          lastError: null,
          nextAttemptAt: null,
        } : {
          status: 'STAGED',
          stagedAt: finishedAt,
          sentAt: finishedAt,
          lastError: null,
          nextAttemptAt: null,
        }).where(and(eq(sapOutbox.id, row.id), eq(sapOutbox.status, 'PROCESSING')));
        terkirim += 1;
      } catch (err) {
        const pesan = err instanceof Error ? err.message : String(err);
        const invalid = err instanceof StagingOrderValidationError || err instanceof StagingGrValidationError;
        const final = row.attempts >= MAX_ATTEMPTS;
        await this.db.update(sapOutbox).set({
          status: invalid ? 'HELD' : final ? 'FAILED' : 'PENDING',
          attempts: invalid ? row.attempts - 1 : row.attempts,
          nextAttemptAt: invalid || final ? null : new Date(Date.now() + retryDelayMs(row.attempts)),
          lastError: pesan.slice(0, 1000),
        }).where(and(eq(sapOutbox.id, row.id), eq(sapOutbox.status, 'PROCESSING')));
        gagal += 1;
        this.logger.warn(
          `dokumen outbox ${row.id} gagal pada percobaan ${row.attempts}/${MAX_ATTEMPTS}: ${pesan}`,
        );
      }
    }

    if (terkirim > 0 || gagal > 0)
      this.logger.log(`gateway ${this.mode}: ${terkirim} berhasil, ${gagal} gagal`);
    return { terkirim, gagal, dilewati };
  }

  /**
   * F-45: membaca hasil posting SAP untuk GR yang sudah masuk staging. Yang
   * ditolak SAP tetap diperiksa (stagedAt terisi), supaya GR yang diproses
   * ulang di SAP otomatis menjadi POSTED. Hanya membaca staging.
   */
  async syncGrResults(): Promise<{ posted: number; failed: number }> {
    if (!this.gateway.readGrResults || !this.aktif) return { posted: 0, failed: 0 };
    const rows = await this.db
      .select({ id: sapOutbox.id, key: sapOutbox.idempotencyKey, status: sapOutbox.status, lastError: sapOutbox.lastError })
      .from(sapOutbox)
      .where(and(eq(sapOutbox.docType, 'GR'), or(eq(sapOutbox.status, 'STAGED'),
        and(eq(sapOutbox.status, 'FAILED'), isNotNull(sapOutbox.stagedAt)))))
      // Tanpa LIMIT: GR yang ditolak dan tidak pernah diperbaiki tidak boleh
      // menutupi GR baru. Gateway membaca per 500 nomor.
      .orderBy(asc(sapOutbox.id));
    if (rows.length === 0) return { posted: 0, failed: 0 };

    const results = await this.gateway.readGrResults(rows.map((row) => row.key));
    let posted = 0;
    let failed = 0;
    for (const row of rows) {
      const result = readStagingGrResult(results.get(row.key));
      // Syarat status lama: pembatalan atau kirim ulang yang terjadi bersamaan tidak ditimpa.
      const same = and(eq(sapOutbox.id, row.id), eq(sapOutbox.status, row.status));
      if (result.status === 'POSTED') {
        await this.db.update(sapOutbox).set({ status: 'POSTED', postedAt: new Date(), sapDocNumber: result.sapDocNumber,
          lastError: null, nextAttemptAt: null }).where(same);
        posted += 1;
      } else if (result.status === 'FAILED') {
        const lastError = `Ditolak SAP: ${result.message}`.slice(0, 1000);
        if (row.status === 'FAILED' && row.lastError === lastError) continue;
        await this.db.update(sapOutbox).set({ status: 'FAILED', lastError, nextAttemptAt: null }).where(same);
        failed += 1;
      }
    }
    if (posted > 0 || failed > 0) this.logger.log(`hasil GR dari SAP: ${posted} terposting, ${failed} ditolak`);
    return { posted, failed };
  }
}
