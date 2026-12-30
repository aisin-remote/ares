import 'server-only';
import { ENTITY_DEFS, isMasterEntity, type SystemLogLevel } from '@ares/contracts';
import {
  and, auditLogs, count, desc, eq, exists, getReadDb, gte, inArray, isNotNull, isNull, like, lt, notInArray, or, orderQueues,
  orderStandards, parts, picklistHeaders, receiptHeaders, sapOutbox, sql, systemLogs, users, vendorCutoffs, vendorParts, vendors,
} from '@ares/db';
import { changedFields, describeActivity, HIDDEN_ACTIVITIES } from '@ares/domain';

/** Kelompok data pada filter tab Aktivitas. */
export const ACTIVITY_GROUPS = {
  order: { label: 'Order Sheet', entities: ['TT_PICKLIST_H'] },
  antrean: { label: 'Antrean & konsumsi', entities: ['TT_ORDER_QUEUE', 'TT_CONSUMPTION'] },
  receiving: { label: 'Receiving', entities: ['TT_RECEIPT_H'] },
  sap: { label: 'SAP', entities: ['TT_SAP_OUTBOX', 'SAP_VB', 'SAP.TM_KANBAN'] },
  master: { label: 'Master data', entities: ['vendors', 'parts', 'vendorParts', 'orderStandards', 'vendorCutoffs', 'holidays', 'bom'] },
  stok: { label: 'Stok WH', entities: ['stock'] },
  akun: { label: 'Akun', entities: ['users'] },
  setting: { label: 'Kebijakan', entities: ['TM_SETTING'] },
} as const;
export type ActivityGroup = keyof typeof ACTIVITY_GROUPS;

interface Filter { q: string; from?: Date; until?: Date; page: number; perPage: number }

const SETTINGS: Record<string, string> = { PO_PULL_DAY: 'Tanggal tarik PO', KANBAN_PRINT_TIMING: 'Waktu cetak kanban' };
/** Pola LIKE untuk kata cari pengguna; `%` dan `_` dibaca sebagai huruf biasa. */
export const pattern = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;
type Doc = { label: string; href?: string };

/** Nama dokumen untuk satu halaman; ID angka tidak berarti apa-apa bagi admin. */
async function documentNames(rows: Array<{ entity: string | null; entityId: string | null }>) {
  const db = getReadDb();
  const names = new Map<string, Doc>();
  const ids = (entity: string) => [...new Set(rows.filter((row) => row.entity === entity).map((row) => Number(row.entityId)))]
    .filter((id) => Number.isSafeInteger(id) && id > 0);
  const load = async <T extends { id: number }>(entity: string, read: (ids: number[]) => Promise<T[]>, doc: (row: T) => Doc) => {
    const wanted = ids(entity);
    if (wanted.length) for (const row of await read(wanted)) names.set(`${entity}:${row.id}`, doc(row));
  };
  await Promise.all([
    load('TT_PICKLIST_H', (list) => db.select({ id: picklistHeaders.id, no: picklistHeaders.picklistNo, publicId: picklistHeaders.publicId })
      .from(picklistHeaders).where(inArray(picklistHeaders.id, list)), (row) => ({ label: row.no, href: `/picklist/${row.publicId}` })),
    load('TT_RECEIPT_H', (list) => db.select({ id: receiptHeaders.id, no: receiptHeaders.receiptNo, publicId: receiptHeaders.publicId })
      .from(receiptHeaders).where(inArray(receiptHeaders.id, list)), (row) => ({ label: row.no, href: `/receiving/${row.publicId}/ringkasan` })),
    load('TT_SAP_OUTBOX', (list) => db.select({ id: sapOutbox.id, no: sapOutbox.idempotencyKey })
      .from(sapOutbox).where(inArray(sapOutbox.id, list)), (row) => ({ label: row.no, href: '/sap' })),
    load('vendors', (list) => db.select({ id: vendors.id, name: vendors.name }).from(vendors).where(inArray(vendors.id, list)),
      (row) => ({ label: row.name })),
    load('vendorParts', (list) => db.select({ id: vendorParts.id, partNo: parts.partNo }).from(vendorParts)
      .innerJoin(parts, eq(vendorParts.partId, parts.id)).where(inArray(vendorParts.id, list)), (row) => ({ label: row.partNo })),
    load('vendorCutoffs', (list) => db.select({ id: vendorCutoffs.id, name: vendors.name }).from(vendorCutoffs)
      .innerJoin(vendors, eq(vendorCutoffs.vendorId, vendors.id)).where(inArray(vendorCutoffs.id, list)), (row) => ({ label: row.name })),
    load('orderStandards', (list) => db.select({ id: orderStandards.id, partNo: parts.partNo }).from(orderStandards)
      .innerJoin(vendorParts, eq(orderStandards.vendorPartId, vendorParts.id)).innerJoin(parts, eq(vendorParts.partId, parts.id))
      .where(inArray(orderStandards.id, list)), (row) => ({ label: row.partNo })),
    load('TT_ORDER_QUEUE', (list) => db.select({ id: orderQueues.id, partNo: parts.partNo }).from(orderQueues)
      .innerJoin(vendorParts, eq(orderQueues.vendorPartId, vendorParts.id)).innerJoin(parts, eq(vendorParts.partId, parts.id))
      .where(inArray(orderQueues.id, list)), (row) => ({ label: row.partNo, href: '/queue' })),
    load('users', (list) => db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, list)), (row) => ({ label: row.name })),
  ]);
  return names;
}

/** Nomor Order Sheet dan penerimaan dicari lewat dokumennya, karena log hanya menyimpan ID. */
function documentMatch(entity: typeof systemLogs.entity | typeof auditLogs.entity, entityId: typeof systemLogs.entityId | typeof auditLogs.entityId, q: string) {
  const db = getReadDb();
  return or(
    and(eq(entity, 'TT_PICKLIST_H'), exists(db.select({ one: sql`1` }).from(picklistHeaders)
      .where(and(eq(picklistHeaders.id, sql`cast(${entityId} as unsigned)`), like(picklistHeaders.picklistNo, pattern(q)))))),
    and(eq(entity, 'TT_RECEIPT_H'), exists(db.select({ one: sql`1` }).from(receiptHeaders)
      .where(and(eq(receiptHeaders.id, sql`cast(${entityId} as unsigned)`), like(receiptHeaders.receiptNo, pattern(q)))))),
  );
}

export async function countOpenErrors(): Promise<number> {
  const [row] = await getReadDb().select({ value: count() }).from(systemLogs)
    .where(and(eq(systemLogs.level, 'ERROR'), isNull(systemLogs.resolvedAt)));
  return row?.value ?? 0;
}

/** F-55: error, penolakan, dan hasil proses otomatis. */
export async function listSystemLogs(opts: Filter & { level: SystemLogLevel; done?: boolean }) {
  const db = getReadDb();
  const where = and(
    eq(systemLogs.level, opts.level),
    opts.level !== 'ERROR' ? undefined : opts.done ? isNotNull(systemLogs.resolvedAt) : isNull(systemLogs.resolvedAt),
    opts.from ? gte(systemLogs.lastAt, opts.from) : undefined,
    opts.until ? lt(systemLogs.lastAt, opts.until) : undefined,
    opts.q ? or(like(systemLogs.message, pattern(opts.q)), like(systemLogs.detail, pattern(opts.q)),
      like(users.name, pattern(opts.q)), documentMatch(systemLogs.entity, systemLogs.entityId, opts.q)) : undefined,
  );
  const [[total], rows] = await Promise.all([
    db.select({ value: count() }).from(systemLogs).leftJoin(users, eq(systemLogs.userId, users.id)).where(where),
    db.select({
      id: systemLogs.id, source: systemLogs.source, path: systemLogs.path, entity: systemLogs.entity, entityId: systemLogs.entityId,
      message: systemLogs.message, detail: systemLogs.detail, hits: systemLogs.hits, firstAt: systemLogs.createdAt,
      lastAt: systemLogs.lastAt, resolvedAt: systemLogs.resolvedAt, user: users.name,
      resolvedBy: sql<string | null>`(select u.NAME from ${users} u where u.ID = ${systemLogs.resolvedById})`,
    }).from(systemLogs).leftJoin(users, eq(systemLogs.userId, users.id)).where(where)
      .orderBy(desc(systemLogs.lastAt), desc(systemLogs.id)).limit(opts.perPage).offset((opts.page - 1) * opts.perPage),
  ]);
  const names = await documentNames(rows);
  return { total: total?.value ?? 0, rows: rows.map((row) => ({ ...row, document: names.get(`${row.entity}:${row.entityId}`) })) };
}
export type SystemLogRow = Awaited<ReturnType<typeof listSystemLogs>>['rows'][number];

/** Data di luar form master yang perubahannya tetap berguna dibaca. */
const EXTRA_FIELDS: Record<string, Array<{ name: string; label: string }>> = {
  TM_SETTING: [{ name: 'value', label: 'Nilai' }],
  'SAP.TM_KANBAN': [{ name: 'qty', label: 'Jumlah per kanban' }, { name: 'backNo', label: 'Back number' },
    { name: 'rack', label: 'Rak' }, { name: 'boxType', label: 'Tipe box' }],
};

/** Perubahan kolom master memakai label form-nya; kolom rujukan hanya disebut, karena isinya ID. */
function describeChanges(entity: string, action: string, before: unknown, after: unknown): string | null {
  const fields: Array<{ name: string; label: string; kind?: string }> = EXTRA_FIELDS[entity]
    ?? (isMasterEntity(entity) ? ENTITY_DEFS[entity].fields : []);
  const changes = changedFields(before, after);
  if (action === 'UPDATE' && changes.length === 0) return 'Disimpan tanpa ada isian yang berubah';
  return changes.flatMap((change) => {
    const field = fields.find((item) => item.name === change.field);
    if (!field) return [];
    return [field.kind === 'reference' ? `${field.label} diganti` : `${field.label}: ${change.before} → ${change.after}`];
  }).join(', ') || null;
}

function snapshotName(entity: string, entityId: string, before: unknown, after: unknown): Doc | undefined {
  if (entity === 'TM_SETTING') return { label: SETTINGS[entityId] ?? entityId };
  if (entity === 'SAP_VB' || entity === 'SAP.TM_KANBAN') return { label: entityId };
  const row = { ...(before as object | null), ...(after as object | null) } as Record<string, unknown>;
  const name = [row.partNo, row.name, row.fileName, row.recordId].find((value) => typeof value === 'string' && value);
  return name ? { label: String(name) } : undefined;
}

/** F-54: jejak perubahan seluruh ARES. Snapshot mentah tidak keluar dari fungsi ini. */
export async function listActivities(opts: Filter & { group?: ActivityGroup }) {
  const db = getReadDb();
  const where = and(
    notInArray(auditLogs.action, HIDDEN_ACTIVITIES),
    opts.group ? inArray(auditLogs.entity, [...ACTIVITY_GROUPS[opts.group].entities]) : undefined,
    opts.from ? gte(auditLogs.at, opts.from) : undefined,
    opts.until ? lt(auditLogs.at, opts.until) : undefined,
    opts.q ? or(like(users.name, pattern(opts.q)), like(auditLogs.entityId, pattern(opts.q)),
      documentMatch(auditLogs.entity, auditLogs.entityId, opts.q)) : undefined,
  );
  const [[total], rows] = await Promise.all([
    db.select({ value: count() }).from(auditLogs).innerJoin(users, eq(auditLogs.userId, users.id)).where(where),
    db.select({
      id: auditLogs.id, at: auditLogs.at, entity: auditLogs.entity, entityId: auditLogs.entityId, action: auditLogs.action,
      before: auditLogs.before, after: auditLogs.after, user: users.name,
    }).from(auditLogs).innerJoin(users, eq(auditLogs.userId, users.id)).where(where)
      .orderBy(desc(auditLogs.at), desc(auditLogs.id)).limit(opts.perPage).offset((opts.page - 1) * opts.perPage),
  ]);
  const names = await documentNames(rows);
  return {
    total: total?.value ?? 0,
    rows: rows.map(({ before, after, ...row }) => {
      const activity = describeActivity(row.entity, row.action, before, after);
      return {
        id: row.id, at: row.at, user: row.user, title: activity.title,
        detail: activity.detail ?? describeChanges(row.entity, row.action, before, after),
        document: names.get(`${row.entity}:${row.entityId}`) ?? snapshotName(row.entity, row.entityId, before, after),
      };
    }),
  };
}
