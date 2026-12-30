import { createHash } from 'node:crypto';
import { ConsoleLogger, Logger } from '@nestjs/common';
import type { Job, Worker } from 'bullmq';
import { SYSTEM_LOG_DAYS, type SystemLogLevel } from '@ares/contracts';
import { and, eq, inArray, isNull, lt, ne, or, sql, systemLogs, type Database } from '@ares/db';
import { describeError, describeJobResult, logGroup, redactLog } from '@ares/domain';

/**
 * F-55: pencatat Log Sistem.
 *
 * Mencatat tidak pernah boleh menggagalkan pekerjaan yang dicatat, jadi semua
 * fungsi di sini menelan error-nya sendiri dan hanya menulis ke konsol.
 */
const CONTEXT = 'SystemLog';
const konsol = new Logger(CONTEXT);

interface LogEntry {
  level: SystemLogLevel;
  source: string;
  path?: string | null;
  entity?: string | null;
  entityId?: string | number | null;
  userId?: number | null;
  message: string;
  detail?: string | null;
}

/** Yang sama digabung: error per kejadian yang belum selesai, penolakan per orang per hari. */
function openKey(e: LogEntry): string | null {
  if (e.level === 'INFO') return null;
  const scope = e.level === 'WARN'
    ? [e.message, e.userId, new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10)]
    : [logGroup(e.message)];
  return createHash('sha256').update(JSON.stringify([e.level, e.source, e.path, e.entity, e.entityId, ...scope])).digest('hex');
}

/** Mengembalikan kunci baris supaya pemanggil bisa membedakan kejadian lain. */
async function save(db: Database, entry: LogEntry): Promise<string | null> {
  const key = openKey(entry);
  const now = new Date();
  const values = {
    message: redactLog(entry.message).slice(0, 500),
    detail: entry.detail ? redactLog(entry.detail).slice(0, 8000) : null,
    userId: entry.userId ?? null,
    lastAt: now,
  };
  await db.insert(systemLogs).values({
    ...values, level: entry.level, source: entry.source.slice(0, 64), path: entry.path?.slice(0, 200) ?? null,
    entity: entry.entity ?? null, entityId: entry.entityId == null ? null : String(entry.entityId).slice(0, 64),
    openKey: key, createdAt: now,
  }).onDuplicateKeyUpdate({ set: { ...values, hits: sql`${systemLogs.hits} + 1` } });
  return key;
}

/** Pintu tunggal pencatatan; konsol server tetap memuat stack lengkapnya. */
export async function recordSystemLog(db: Database, entry: Omit<LogEntry, 'message'> & { message?: string; error?: unknown }): Promise<void> {
  const { error, ...rest } = entry;
  if (entry.level === 'ERROR')
    konsol.error(`${entry.source} ${entry.path ?? ''} gagal`.replace(/\s+/g, ' '), error instanceof Error ? error.stack : entry.message ?? String(error));
  try {
    await save(db, { ...describeError(error), ...rest } as LogEntry);
  } catch (err) {
    konsol.warn(`Log Sistem gagal disimpan: ${describeError(err).message}`);
  }
}

/** Data job berisi OTP dan alamat email; hanya ID dokumen dan pelakunya yang boleh diambil. */
function jobContext(job: Job | undefined) {
  const d = (job?.data ?? {}) as { picklistId?: number; vendorPartId?: number; userId?: number; actor?: { userId?: number }; target?: { vendorId?: number } };
  const [entity, entityId] = d.picklistId ? ['TT_PICKLIST_H', d.picklistId]
    : d.vendorPartId ? ['vendorParts', d.vendorPartId]
    : d.target?.vendorId ? ['vendors', d.target.vendorId] : [null, null];
  return { entity, entityId: entityId == null ? null : String(entityId), userId: Number(d.userId ?? d.actor?.userId) || null };
}

/** Hasil satu job: data bermasalah dicatat, dan error lama proses yang sama ditutup bila sudah pulih. */
export async function recordJobResult(db: Database, job: Pick<Job, 'name' | 'data'>, result: unknown): Promise<void> {
  try {
    const base = { source: job.name, ...jobContext(job as Job) };
    const outcome = describeJobResult(job.name, result);
    if (outcome.note) await save(db, { ...base, level: 'INFO', message: outcome.note, detail: outcome.problem ? null : outcome.detail });
    const key = outcome.problem
      ? await save(db, { ...base, level: 'ERROR', message: outcome.problem, detail: outcome.detail }) : null;
    // Job yang selesai membuktikan error sebelumnya sudah lewat, kecuali masalah yang baru saja dicatat.
    if (outcome.recovered || key) {
      await db.update(systemLogs).set({ resolvedAt: new Date(), openKey: null }).where(and(
        eq(systemLogs.level, 'ERROR'), isNull(systemLogs.resolvedAt), eq(systemLogs.source, base.source),
        base.entity ? and(eq(systemLogs.entity, base.entity), eq(systemLogs.entityId, base.entityId!)) : isNull(systemLogs.entity),
        key ? or(isNull(systemLogs.openKey), ne(systemLogs.openKey, key)) : undefined,
      ));
    }
  } catch (err) {
    konsol.warn(`Log Sistem gagal disimpan: ${describeError(err).message}`);
  }
}

/** Dipasang di semua worker, menggantikan `on('failed')` yang hanya menulis ke konsol. */
export function watchWorker(worker: Worker, db: Database): void {
  worker.on('failed', (job, error) =>
    void recordSystemLog(db, { level: 'ERROR', source: job?.name ?? worker.name, ...jobContext(job), error }));
  worker.on('completed', (job, result) => void recordJobResult(db, job, result));
}

/** Admin menandai error sudah ditangani; kejadian berikutnya menjadi baris baru. */
export async function resolveSystemLogs(db: Database, ids: number[], userId: number): Promise<number> {
  const [result] = await db.update(systemLogs).set({ resolvedAt: new Date(), resolvedById: userId, openKey: null })
    .where(and(inArray(systemLogs.id, ids), eq(systemLogs.level, 'ERROR'), isNull(systemLogs.resolvedAt)));
  return result.affectedRows;
}

export async function purgeSystemLogs(db: Database, now = new Date()): Promise<{ deleted: number }> {
  const [result] = await db.delete(systemLogs)
    .where(lt(systemLogs.lastAt, new Date(now.getTime() - SYSTEM_LOG_DAYS * 24 * 3600_000)));
  return { deleted: result.affectedRows };
}

/**
 * Logger aplikasi: setiap `logger.error` di service ikut tersimpan, termasuk
 * yang ditulis nanti, tanpa perlu mengubah tempat pemanggilannya.
 */
export class SystemLogger extends ConsoleLogger {
  constructor(private readonly db: Database) { super(); }

  override error(message: unknown, ...rest: unknown[]): void {
    super.error(message, ...(rest as [string]));
    const source = rest.at(-1);
    // Sudah disimpan oleh recordSystemLog dengan keterangan yang lebih lengkap.
    if (typeof source !== 'string' || source === CONTEXT) return;
    const cause = rest.length > 1 ? rest[0] : undefined;
    const info = describeError(cause instanceof Error ? cause : message);
    void save(this.db, {
      level: 'ERROR', source, ...info,
      message: cause instanceof Error && typeof message === 'string' ? `${message}: ${info.message}` : info.message,
    }).catch((err: unknown) => super.warn(`Log Sistem gagal disimpan: ${describeError(err).message}`, CONTEXT));
  }
}
