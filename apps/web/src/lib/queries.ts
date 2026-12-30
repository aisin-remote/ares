import { canPrintBeforeShipment } from '@ares/db';
import 'server-only';
import {
  getReadDb,
  MASTER_TABLES,
  masterSourceFilter,
  and,
  asc,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  isNotNull,
  lt,
  lte,
  max,
  or,
  like,
  sql,
  roles,
  plants,
  poLines,
  poHeaders,
} from '@ares/db';
import {
  sapOutbox,
  users,
  picklistHeaders,
  picklistLines,
  kanbans,
  receiptHeaders,
  receiptLines,
  stockMutations,
  stockSnapshots,
  scanEvents,
  vendors,
  vendorParts,
  orderStandards,
  vendorCutoffs,
  parts,
  holidays,
  consumptions,
  mesFailures,
  mesCursors,
  orderQueues,
  deliverySchedules,
} from '@ares/db';
import type { PicklistStatus, PicklistType, ReceiptStatus, SupplierOrderStandard, LivePoOverview } from '@ares/contracts';
import { getEntityDef, type MasterEntity } from '@ares/contracts';
import { deliveryForCutoff, nextCutoff, suggestManualDelivery, orderSheetDisplayNo, pickPoItem, missingBoxes } from '@ares/domain';
import type { GlobalSearchResult, NavNotification } from './shell-types';
import { cache } from 'react';
import { apiFetch } from './api';
import { countOpenErrors, pattern } from './system-log';

const getDb = getReadDb;

export type MasterOption = {
  value: number;
  label: string;
  short?: string;
  key?: string;
  inactive?: true;
};
type RefEntity = MasterEntity | 'roles' | 'plants' | 'poLines';

/** Baca master langsung dari DB; hanya kolom registry yang dikirim ke browser. */
export async function listMaster(
  entity: MasterEntity,
  { page, perPage, q }: { page: number; perPage: number; q?: string },
) {
  const db = getDb();
  const def = getEntityDef(entity);
  // Peta tabel memang heterogen. Pemilihan kolom tetap dibatasi registry, bukan input pengguna.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const table: any = MASTER_TABLES[entity];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const columns: Record<string, any> = { id: table.id };
  for (const field of def.fields) {
    if (field.kind !== 'password' && table[field.name]) columns[field.name] = table[field.name];
  }
  const filters = q
    ? def.searchFields.filter((name) => table[name]).map((name) => like(table[name], `%${q}%`))
    : [];
  if (q && entity === 'vendorCutoffs') {
    filters.push(inArray(vendorCutoffs.vendorId, db.select({ id: vendors.id }).from(vendors)
      .where(or(like(vendors.name, `%${q}%`), like(vendors.sapVendorNo, `%${q}%`)))));
  }
  const where = and(masterSourceFilter(entity), filters.length ? or(...filters) : undefined);
  const [rows, totals] = await Promise.all([
    db
      .select(columns)
      .from(table)
      .where(where)
      .orderBy(asc(table[def.defaultSort] ?? table.id))
      .limit(perPage)
      .offset((page - 1) * perPage),
    db.select({ value: count() }).from(table).where(where),
  ]);
  const total = totals[0]?.value ?? 0;
  return {
    data: rows as Array<Record<string, unknown> & { id: number }>,
    meta: { page, perPage, total, totalPages: Math.max(1, Math.ceil(total / perPage)) },
  };
}

/** Pilihan referensi untuk form dan nama ringkas pada tabel. */
export async function getMasterOptions(
  entity: RefEntity,
  includeInactive = false,
  ids?: readonly number[],
): Promise<MasterOption[]> {
  if (ids?.length === 0) return [];
  const db = getDb();
  if (entity === 'roles') {
    const rows = await db
      .select({ id: roles.id, name: roles.name, label: roles.label })
      .from(roles)
      .where(ids ? inArray(roles.id, [...ids]) : undefined)
      .orderBy(asc(roles.name));
    return rows.map((row) => ({
      value: row.id,
      label: row.label ?? row.name,
      short: row.label ?? row.name,
      key: row.name,
    }));
  }
  if (entity === 'plants') {
    const rows = await db
      .select({ id: plants.id, code: plants.code, name: plants.name })
      .from(plants)
      .where(and(eq(plants.isActive, true), ids ? inArray(plants.id, [...ids]) : undefined))
      .orderBy(asc(plants.code));
    return rows.map((row) => ({
      value: row.id,
      label: `${row.code} — ${row.name}`,
      short: row.code,
    }));
  }
  if (entity === 'poLines') {
    const rows = await db
      .select({ id: poLines.id, poNo: poHeaders.sapPoNo, item: poLines.item, partNo: parts.partNo })
      .from(poLines)
      .innerJoin(poHeaders, eq(poLines.poId, poHeaders.id))
      .innerJoin(parts, eq(poLines.partId, parts.id))
      .where(and(eq(poHeaders.source, 'SAP'), eq(parts.source, 'SAP'), ids ? inArray(poLines.id, [...ids]) : undefined))
      .orderBy(asc(poHeaders.sapPoNo), asc(poLines.item));
    return rows.map((row) => ({
      value: row.id,
      label: `${row.poNo}/${row.item} — ${row.partNo}`,
      short: `${row.poNo}/${row.item}`,
    }));
  }
  if (entity === 'vendorParts') {
    const rows = await db
      .select({
        id: vendorParts.id,
        vendorName: vendors.name,
        partNo: parts.partNo,
        backNo: vendorParts.backNo,
        isActive: vendorParts.isActive,
      })
      .from(vendorParts)
      .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id))
      .innerJoin(parts, eq(vendorParts.partId, parts.id))
      .where(and(eq(vendorParts.source, 'SAP'), eq(vendors.source, 'SAP'), eq(parts.source, 'SAP'), ids ? inArray(vendorParts.id, [...ids]) : undefined))
      .orderBy(asc(vendors.name), asc(parts.partNo));
    return rows
      .filter((row) => includeInactive || row.isActive)
      .map((row) => ({
        value: row.id,
        label: `${row.vendorName} — ${row.partNo} (${row.backNo})`,
        short: `${row.partNo} · ${row.vendorName}`,
        ...(row.isActive ? {} : { inactive: true as const }),
      }));
  }
  // Kapasitas awal 3.000 part supplier (PRD §9); opsi referensi harus mencakup
  // semuanya, jadi hanya kolom yang benar-benar dipakai label yang dibaca —
  // bukan seluruh kolom registry seperti pada daftar master.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const table: any = MASTER_TABLES[entity];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const columns: Record<string, any> = { id: table.id };
  for (const name of ['sapVendorNo', 'partNo', 'npk', 'date', 'name', 'isActive']) {
    if (table[name]) columns[name] = table[name];
  }
  const sort = getEntityDef(entity).defaultSort;
  const all = (await db
    .select(columns)
    .from(table)
    .where(and(masterSourceFilter(entity), ids ? inArray(table.id, [...ids]) : undefined))
    .orderBy(asc(table[sort] ?? table.id))) as Array<Record<string, unknown> & { id: number }>;
  const rows = includeInactive ? all : all.filter((row) => row.isActive !== false);
  return rows.map((row) => {
    const code = row.sapVendorNo ?? row.partNo ?? row.npk ?? row.date;
    const name = row.name;
    return {
      value: row.id,
      label: [code, name].filter(Boolean).join(' — ') || String(row.id),
      short: String(code ?? name ?? row.id),
      ...(row.isActive === false ? { inactive: true as const } : {}),
    };
  });
}

/** Simulasi F-04/F-05 per supplier, tanpa menjalankan job cutoff. */
export async function getNextCutoffPreviews(now = new Date(), plantId?: number) {
  const db = getDb();
  const [cutoffs, holidayRows, vendorRows] = await Promise.all([
    db
      .select({
        vendorId: vendors.id,
        vendorName: vendors.name,
        workdays: vendorCutoffs.workdays,
        leadDays: vendorCutoffs.leadDays,
        arrivalTime: vendorCutoffs.arrivalTime,
        holidayShift: vendorCutoffs.holidayShift,
      })
      .from(vendorCutoffs)
      .innerJoin(vendors, eq(vendorCutoffs.vendorId, vendors.id))
      .where(
        and(
          eq(vendorCutoffs.isActive, true),
          eq(vendors.isActive, true),
          plantId ? eq(vendors.plantId, plantId) : undefined,
        ),
      )
      .orderBy(asc(vendors.name)),
    db.select({ date: holidays.date }).from(holidays).where(eq(holidays.isActive, true)),
    db
      .select({ id: vendors.id, name: vendors.name, code: vendors.sapVendorNo })
      .from(vendors)
      .where(and(eq(vendors.isActive, true), plantId ? eq(vendors.plantId, plantId) : undefined))
      .orderBy(asc(vendors.name)),
  ]);
  const dates = holidayRows.map((row) => row.date);
  type Preview = {
    vendorId: number;
    vendorName: string;
    vendorCode: string | null;
    cutoffAt: Date | null;
    deliveryDate: string | null;
    arrivalAt: Date | null;
    warning: string | null;
  };
  const byVendor = new Map<number, Preview>(
    vendorRows.map((vendor) => [
      vendor.id,
      {
        vendorId: vendor.id,
        vendorName: vendor.name,
        vendorCode: vendor.code,
        cutoffAt: null,
        deliveryDate: null,
        arrivalAt: null,
        warning: 'Belum ada jadwal cutoff aktif',
      },
    ]),
  );
  for (const row of cutoffs) {
    let result;
    try {
      result = nextCutoff({
        now,
        workdays: row.workdays,
        leadDays: row.leadDays,
        arrivalTime: row.arrivalTime,
        holidayShift: row.holidayShift,
        holidays: dates,
      });
    } catch {
      const current = byVendor.get(row.vendorId);
      if (current && !current.cutoffAt) current.warning = 'Jadwal cutoff tidak valid';
      continue;
    }
    if (!result) continue;
    const current = byVendor.get(row.vendorId);
    if (!current?.cutoffAt || result.cutoffAt < current.cutoffAt)
      byVendor.set(row.vendorId, { vendorId: row.vendorId, vendorName: row.vendorName,
        vendorCode: current?.vendorCode ?? null, ...result, warning: null });
  }
  return [...byVendor.values()].sort((a, b) => a.vendorName.localeCompare(b.vendorName));
}

/**
 * Query BACA untuk Server Component.
 *
 * Aturan repo: halaman membaca database langsung dari sini (tanpa hop ke API),
 * semua TULIS lewat apps/api. Tambahkan fungsi per halaman, jangan per tabel.
 *
 * ponytail: baru dashboard dan picklist; query antrean, receiving, dan stok
 * menyusul bersama skemanya (PRD bagian 7).
 */
export async function getDashboardSummary(schedule?: {
  startDate: string;
  endDate: string;
  plantId?: number;
  /** Filter Gantt; diabaikan → ikut plantId; `null` = semua plant. */
  deliveryPlantId?: number | null;
}) {
  const db = getDb();
  const earlyPrint = await canPrintBeforeShipment(db);
  const { startDate, endDate } = getDeliveryDateRange({
    start_date: schedule?.startDate ?? hariIniJakarta(),
    end_date: schedule?.endDate ?? hariIniJakarta(),
  });
  const deliveryPlantId =
    schedule?.deliveryPlantId === undefined
      ? schedule?.plantId
      : (schedule.deliveryPlantId ?? undefined);
  const awalHari = new Date(`${hariIniJakarta()}T00:00:00+07:00`);
  const akhirHari = new Date(awalHari.getTime() + 24 * 60 * 60 * 1000);
  const awalJadwal = new Date(`${startDate}T00:00:00+07:00`);
  const akhirJadwal = new Date(`${endDate}T00:00:00+07:00`);
  const akhirJadwalEksklusif = new Date(akhirJadwal.getTime() + 86_400_000);
  const [
    statusHariIni,
    reminderOrders,
    outboxPending,
    grFailed,
    blockedQueues,
    deliverySchedule,
    recurringSchedule,
    mesSync,
    grStaged,
  ] = await Promise.all([
    db
      .select({ status: picklistHeaders.status, value: count() })
      .from(picklistHeaders)
      .where(
        and(
          gte(picklistHeaders.createdAt, awalHari),
          lt(picklistHeaders.createdAt, akhirHari),
          schedule?.plantId ? eq(picklistHeaders.plantId, schedule.plantId) : undefined,
        ),
      )
      .groupBy(picklistHeaders.status),
    db
      .select({
        vendorId: vendors.id,
        vendorName: vendors.name,
        publicId: picklistHeaders.publicId,
        picklistNo: picklistHeaders.picklistNo,
        revision: picklistHeaders.revision,
        deliveryDate: picklistHeaders.deliveryDate,
        arrivalTime: picklistHeaders.arrivalTime,
        status: picklistHeaders.status,
        downloadedAt: picklistHeaders.downloadedAt,
        downloadReminderAt: picklistHeaders.downloadReminderAt,
        confirmReminderAt: picklistHeaders.confirmReminderAt,
      })
      .from(picklistHeaders)
      .innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id))
      .where(
        and(
          inArray(picklistHeaders.status, ['ISSUED', 'DOWNLOADED']),
          isNull(picklistHeaders.shippedAt),
          or(
            and(eq(picklistHeaders.status, 'ISSUED'), isNull(picklistHeaders.downloadedAt), isNotNull(picklistHeaders.downloadReminderAt)),
            isNotNull(picklistHeaders.confirmReminderAt),
          ),
          schedule?.plantId ? eq(picklistHeaders.plantId, schedule.plantId) : undefined,
        ),
      )
      .orderBy(asc(vendors.name), asc(picklistHeaders.deliveryDate), asc(picklistHeaders.arrivalTime), asc(picklistHeaders.id)),
    db
      .select({ value: count() })
      .from(sapOutbox)
      .where(
        and(
          sql`${sapOutbox.status} = 'PENDING'`,
          schedule?.plantId ? eq(sapOutbox.plantId, schedule.plantId) : undefined,
        ),
      ),
    db
      .select({ value: count() })
      .from(sapOutbox)
      .where(
        and(
          eq(sapOutbox.status, 'FAILED'),
          eq(sapOutbox.docType, 'GR'),
          schedule?.plantId ? eq(sapOutbox.plantId, schedule.plantId) : undefined,
        ),
      ),
    db
      .select({
        id: orderQueues.id,
        vendorName: vendors.name,
        partNo: parts.partNo,
        pcs: orderQueues.pcs,
        cutoffAt: orderQueues.cutoffAt,
        reason: orderQueues.blockedReason,
      })
      .from(orderQueues)
      .innerJoin(vendorParts, eq(orderQueues.vendorPartId, vendorParts.id))
      .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id))
      .innerJoin(parts, eq(vendorParts.partId, parts.id))
      .where(
        and(
          eq(orderQueues.status, 'OPEN'),
          like(orderQueues.blockedReason, 'PO_OPEN_QTY%'),
          schedule?.plantId ? eq(vendors.plantId, schedule.plantId) : undefined,
        ),
      )
      .orderBy(asc(orderQueues.cutoffAt), asc(vendors.name)),
    db
      .select({
        id: picklistHeaders.publicId,
        picklistNo: picklistHeaders.picklistNo,
        revision: picklistHeaders.revision,
        vendorId: vendors.id,
        vendorName: vendors.name,
        status: picklistHeaders.status,
        cutoffAt: picklistHeaders.cutoffAt,
        deliveryDate: picklistHeaders.deliveryDate,
        arrivalTime: picklistHeaders.arrivalTime,
        truckStation: vendors.truckStation,
        receiving: sql<number>`exists(select 1 from ${receiptHeaders} where ${receiptHeaders.picklistId} = ${picklistHeaders.id} and ${receiptHeaders.status} <> 'CANCELLED')`,
        boxOrdered: sql<number>`(select coalesce(sum(case when ${picklistLines.usesKanban} then ${picklistLines.boxOrdered} else 0 end), 0) from ${picklistLines} where ${picklistLines.picklistId} = ${picklistHeaders.id})`,
      })
      .from(picklistHeaders)
      .innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id))
      .where(
        and(
          inArray(picklistHeaders.status, [
            'ISSUED',
            'DOWNLOADED',
            'SHIPPED',
            'PARTIAL',
            'COMPLETE',
            'RECOVERED',
          ]),
          deliveryPlantId ? eq(picklistHeaders.plantId, deliveryPlantId) : undefined,
          gte(picklistHeaders.deliveryDate, startDate),
          lt(
            picklistHeaders.deliveryDate,
            addCalendarDays(endDate, 1),
          ),
        ),
      )
      .orderBy(
        asc(vendors.name),
        asc(picklistHeaders.deliveryDate),
        asc(picklistHeaders.arrivalTime),
      ),
    db
      .select({
        id: deliverySchedules.id,
        supplierLabel: deliverySchedules.supplierLabel,
        truckStation: deliverySchedules.truckStation,
        dayOfWeek: deliverySchedules.dayOfWeek,
        arrivalTime: deliverySchedules.arrivalTime,
        durationMinutes: deliverySchedules.durationMinutes,
      })
      .from(deliverySchedules)
      .where(
        and(
          eq(deliverySchedules.isActive, true),
          deliveryPlantId ? eq(deliverySchedules.plantId, deliveryPlantId) : undefined,
        ),
      )
      .orderBy(asc(deliverySchedules.dayOfWeek), asc(deliverySchedules.arrivalTime)),
    // Pemantauan: tarik konsumsi berhenti, atau GR lama tidak diproses SAP.
    db.select({ value: max(mesCursors.syncedAt) }).from(mesCursors),
    db
      .select({ value: count() })
      .from(sapOutbox)
      .where(
        and(
          eq(sapOutbox.status, 'STAGED'),
          eq(sapOutbox.docType, 'GR'),
          lt(sapOutbox.stagedAt, new Date(Date.now() - 86_400_000)),
          schedule?.plantId ? eq(sapOutbox.plantId, schedule.plantId) : undefined,
        ),
      ),
  ]);
  // Satu hasil baca untuk angka dashboard dan rincian kedua pengingat (F-08).
  type Document = { publicId: string; number: string; deliveryDate: string; arrivalTime: string; pendingDownload: boolean; pendingConfirmation: boolean };
  const byVendor = new Map<number, { vendorId: number; vendorName: string; orders: Document[]; belumUnduh: number; belumKonfirmasi: number }>();
  for (const row of reminderOrders) {
    if (!earlyPrint && !row.confirmReminderAt) continue;
    let vendor = byVendor.get(row.vendorId);
    if (!vendor) {
      vendor = { vendorId: row.vendorId, vendorName: row.vendorName, orders: [], belumUnduh: 0, belumKonfirmasi: 0 };
      byVendor.set(row.vendorId, vendor);
    }
    const pendingDownload = earlyPrint && row.status === 'ISSUED' && !row.downloadedAt && !!row.downloadReminderAt;
    const pendingConfirmation = !!row.confirmReminderAt;
    if (pendingDownload) vendor.belumUnduh++;
    if (pendingConfirmation) vendor.belumKonfirmasi++;
    vendor.orders.push({
      publicId: row.publicId, number: orderSheetDisplayNo(row.picklistNo, row.revision),
      deliveryDate: row.deliveryDate, arrivalTime: row.arrivalTime, pendingDownload, pendingConfirmation,
    });
  }
  const recurringInstances = expandRecurringSchedules(
    recurringSchedule,
    startDate,
    endDate,
  );
  const actualInstances = deliverySchedule.map((row) => {
    const arrivalAt = new Date(`${row.deliveryDate}T${String(row.arrivalTime).slice(0, 8)}+07:00`);
    return {
      key: `actual:${row.id}`,
      kind: 'ACTUAL' as const,
      id: row.id,
      picklistNo: row.picklistNo,
      revision: row.revision,
      vendorName: row.vendorName,
      status: row.status,
      arrivalAt,
      endAt: new Date(arrivalAt.getTime() + 120 * 60_000),
      boxOrdered: Number(row.boxOrdered),
      truckStation: row.truckStation,
      receiving: Boolean(Number(row.receiving)),
    };
  });
  const picklistHariIni = Object.fromEntries(
    statusHariIni.map((row) => [row.status, Number(row.value)]),
  ) as Partial<Record<PicklistStatus, number>>;
  return {
    picklistHariIni,
    totalPicklistHariIni: statusHariIni.reduce((sum, row) => sum + Number(row.value), 0),
    supplierTertinggal: [...byVendor.values()],
    outboxPending: outboxPending[0]?.value ?? 0,
    grFailed: grFailed[0]?.value ?? 0,
    /** Tarik MES/outbound staging terakhir yang berhasil; null = belum pernah berjalan. */
    mesSyncedAt: mesSync[0]?.value ?? null,
    grStaged: Number(grStaged[0]?.value ?? 0),
    blockedQueues,
    deliverySchedule: [...recurringInstances, ...actualInstances].sort(
      (a, b) =>
        a.vendorName.localeCompare(b.vendorName) || a.arrivalAt.getTime() - b.arrivalAt.getTime(),
    ),
    deliveryWindow: { start: awalJadwal, end: akhirJadwalEksklusif, today: hariIniJakarta() },
  };
}

function expandRecurringSchedules(
  rows: Array<{
    id: number;
    supplierLabel: string;
    truckStation: string;
    dayOfWeek: number;
    arrivalTime: string;
    durationMinutes: number;
  }>,
  startDate: string,
  endDate: string,
) {
  const result: Array<{
    key: string;
    kind: 'PLANNED';
    id: number;
    picklistNo: null;
    revision: number;
    vendorName: string;
    status: null;
    arrivalAt: Date;
    endAt: Date;
    boxOrdered: null;
    truckStation: string;
  }> = [];
  for (let date = startDate; date <= endDate; date = addCalendarDays(date, 1)) {
    const jsDay = new Date(`${date}T12:00:00Z`).getUTCDay();
    const isoDay = jsDay === 0 ? 7 : jsDay;
    for (const row of rows) {
      if (row.dayOfWeek !== isoDay) continue;
      const arrivalAt = new Date(`${date}T${String(row.arrivalTime).slice(0, 8)}+07:00`);
      result.push({
        key: `planned:${row.id}:${date}`,
        kind: 'PLANNED',
        id: row.id,
        picklistNo: null,
        revision: 0,
        vendorName: row.supplierLabel,
        status: null,
        arrivalAt,
        endAt: new Date(arrivalAt.getTime() + row.durationMinutes * 60_000),
        boxOrdered: null,
        truckStation: row.truckStation,
      });
    }
  }
  return result;
}

/** Rentang awal jadwal receiving: Senin sampai Minggu pada minggu berjalan. */
export function getDeliveryDateRange(params: { start_date?: string; end_date?: string }) {
  const today = hariIniJakarta();
  const date = new Date(`${today}T12:00:00Z`);
  const mondayOffset = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - mondayOffset);
  const defaultStart = date.toISOString().slice(0, 10);
  date.setUTCDate(date.getUTCDate() + 6);
  const defaultEnd = date.toISOString().slice(0, 10);
  const valid = (value: string | undefined): value is string => {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1000-01-01' || value > '9999-12-30') return false;
    const parsed = new Date(`${value}T00:00:00Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  };
  const requestedStart = valid(params.start_date) ? params.start_date! : defaultStart;
  const requestedEnd = valid(params.end_date) ? params.end_date! : defaultEnd;
  if (requestedStart > requestedEnd) return { startDate: defaultStart, endDate: defaultEnd };
  const days = (Date.parse(requestedEnd) - Date.parse(requestedStart)) / 86_400_000 + 1;
  return { startDate: requestedStart, endDate: days > 31 ? addCalendarDays(requestedStart, 30) : requestedEnd };
}

// ─── Picklist (F-17, F-20, F-21) ────────────────────────────────────────────

/**
 * Batas data pembaca: id vendor untuk akun supplier, null untuk akun internal.
 *
 * Parameter WAJIB di setiap query picklist, bukan opsional. Kalau opsional,
 * satu pemanggil yang lupa mengisinya akan menampilkan order seluruh supplier
 * tanpa satu pun galat; dengan wajib, kelalaian itu gagal saat kompilasi
 * (aturan repo 9).
 */
export type VendorScope = number | null;

const scopeVendor = (scope: VendorScope) =>
  scope === null ? undefined : eq(picklistHeaders.vendorId, scope);

/** UUID baru untuk URL; angka lama tetap diterima selama masa transisi bookmark. */
const picklistReference = (reference: string) => {
  const legacyId = /^\d+$/.test(reference) ? Number(reference) : null;
  return legacyId && Number.isSafeInteger(legacyId)
    ? or(eq(picklistHeaders.publicId, reference), eq(picklistHeaders.id, legacyId))
    : eq(picklistHeaders.publicId, reference);
};

const receiptReference = (reference: string) => {
  const legacyId = /^\d+$/.test(reference) ? Number(reference) : null;
  return legacyId && Number.isSafeInteger(legacyId)
    ? or(eq(receiptHeaders.publicId, reference), eq(receiptHeaders.id, legacyId))
    : eq(receiptHeaders.publicId, reference);
};

/** Data lintas modul untuk command palette; seluruh hasil tetap mengikuti scope sesi. */
export async function searchGlobalData(opts: {
  q: string;
  plantId: number | undefined;
  vendorId: number | null;
  permissions: string[];
}): Promise<GlobalSearchResult[]> {
  const db = getDb();
  const permissions = new Set(opts.permissions);
  const escaped = opts.q.replace(/[\\%_]/g, '\\$&');
  const pattern = `%${escaped}%`;
  const kanbanQuery = opts.q.replace(/^ARES:K:/i, '').trim();
  const kanbanPattern = `%${kanbanQuery.replace(/[\\%_]/g, '\\$&')}%`;
  const orderHref = (id: string) => (opts.vendorId == null ? `/picklist/${id}` : `/portal/${id}`);
  const orderScope = and(
    (opts.plantId == null ? undefined : eq(picklistHeaders.plantId, opts.plantId)),
    opts.vendorId == null ? undefined : eq(picklistHeaders.vendorId, opts.vendorId),
  );

  const [orders, receipts, cards, partRows, vendorRows] = await Promise.all([
    permissions.has('picklist.read')
      ? db
          .select({
            publicId: picklistHeaders.publicId,
            picklistNo: picklistHeaders.picklistNo,
            revision: picklistHeaders.revision,
            status: picklistHeaders.status,
            vendorName: vendors.name,
            deliveryDate: picklistHeaders.deliveryDate,
          })
          .from(picklistHeaders)
          .innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id))
          .where(
            and(
              orderScope,
              or(like(picklistHeaders.picklistNo, pattern), like(vendors.name, pattern)),
            ),
          )
          .orderBy(desc(picklistHeaders.id))
          .limit(6)
      : Promise.resolve([]),
    opts.vendorId == null && permissions.has('receipt.read')
      ? db
          .select({
            publicId: receiptHeaders.publicId,
            receiptNo: receiptHeaders.receiptNo,
            status: receiptHeaders.status,
            picklistNo: picklistHeaders.picklistNo,
            vendorName: vendors.name,
          })
          .from(receiptHeaders)
          .innerJoin(picklistHeaders, eq(receiptHeaders.picklistId, picklistHeaders.id))
          .innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id))
          .where(
            and(
              (opts.plantId == null ? undefined : eq(receiptHeaders.plantId, opts.plantId)),
              or(
                like(receiptHeaders.receiptNo, pattern),
                like(picklistHeaders.picklistNo, pattern),
                like(vendors.name, pattern),
              ),
            ),
          )
          .orderBy(desc(receiptHeaders.id))
          .limit(5)
      : Promise.resolve([]),
    permissions.has('picklist.read') && kanbanQuery.length >= 2
      ? db
          .select({
            id: kanbans.id,
            serial: kanbans.serial,
            picklistPublicId: picklistHeaders.publicId,
            picklistNo: picklistHeaders.picklistNo,
            vendorName: vendors.name,
          })
          .from(kanbans)
          .innerJoin(picklistLines, eq(kanbans.picklistLineId, picklistLines.id))
          .innerJoin(picklistHeaders, eq(picklistLines.picklistId, picklistHeaders.id))
          .innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id))
          .where(and(orderScope, like(kanbans.id, kanbanPattern)))
          .orderBy(desc(kanbans.createdAt))
          .limit(5)
      : Promise.resolve([]),
    opts.vendorId == null && (permissions.has('stock.read') || permissions.has('master.read'))
      ? db
          .select({
            id: parts.id,
            partNo: parts.partNo,
            name: parts.name,
            sapMaterialNo: parts.sapMaterialNo,
          })
          .from(parts)
          .where(
            and(eq(parts.source, 'SAP'), or(
              like(parts.partNo, pattern),
              like(parts.name, pattern),
              like(parts.sapMaterialNo, pattern),
            )),
          )
          .orderBy(asc(parts.partNo))
          .limit(6)
      : Promise.resolve([]),
    opts.vendorId == null && permissions.has('master.read')
      ? db
          .select({
            name: vendors.name,
            sapVendorNo: vendors.sapVendorNo,
            scheduleCode: vendors.scheduleCode,
          })
          .from(vendors)
          .where(
            and(eq(vendors.source, 'SAP'), or(
              like(vendors.name, pattern),
              like(vendors.sapVendorNo, pattern),
              like(vendors.scheduleCode, pattern),
            )),
          )
          .orderBy(asc(vendors.name))
          .limit(5)
      : Promise.resolve([]),
  ]);

  return [
    ...orders.map(
      (row): GlobalSearchResult => ({
        type: 'Order Sheet',
        title: orderSheetDisplayNo(row.picklistNo, row.revision),
        subtitle: `${row.vendorName} · kirim ${row.deliveryDate} · ${row.status}`,
        href: orderHref(row.publicId),
        icon: 'ClipboardList',
      }),
    ),
    ...receipts.map(
      (row): GlobalSearchResult => ({
        type: 'Receipt',
        title: row.receiptNo,
        subtitle: `${row.picklistNo} · ${row.vendorName} · ${row.status}`,
        href: `/receiving/${row.publicId}/ringkasan`,
        icon: 'Truck',
      }),
    ),
    ...cards.map(
      (row): GlobalSearchResult => ({
        type: 'Kanban',
        title: row.id,
        subtitle: `${row.picklistNo} · ${row.vendorName} · serial ${row.serial}`,
        href: orderHref(row.picklistPublicId),
        icon: 'ScanLine',
      }),
    ),
    ...partRows.map(
      (row): GlobalSearchResult => ({
        type: 'Part',
        title: row.partNo,
        subtitle: `${row.name} · SAP ${row.sapMaterialNo}`,
        href: permissions.has('stock.read')
          ? `/stock/${row.id}`
          : `/master/parts?q=${encodeURIComponent(row.partNo)}`,
        icon: 'Package',
      }),
    ),
    ...vendorRows.map(
      (row): GlobalSearchResult => ({
        type: 'Supplier',
        title: row.name,
        subtitle: [row.sapVendorNo && `SAP ${row.sapVendorNo}`, row.scheduleCode]
          .filter(Boolean)
          .join(' · '),
        href: `/master/vendors?q=${encodeURIComponent(row.name)}`,
        icon: 'Building2',
      }),
    ),
  ].slice(0, 18);
}

/** Ringkasan tindakan operasional untuk tombol notifikasi di topbar. */
export async function getNavNotifications(opts: {
  role?: string | null;
  plantId: number | undefined;
  vendorId: number | null;
  permissions: string[];
}): Promise<NavNotification[]> {
  const db = getDb();
  const permissions = new Set(opts.permissions);
  const orderScope = and(
    (opts.plantId == null ? undefined : eq(picklistHeaders.plantId, opts.plantId)),
    opts.vendorId == null ? undefined : eq(picklistHeaders.vendorId, opts.vendorId),
  );
  const zero = Promise.resolve([{ value: 0 }]);
  const [issued, downloaded, failedSap, readyQueue, blockedQueue, unconfirmed, recoveryPending, systemErrors] = await Promise.all([
    permissions.has('picklist.read')
      ? db
          .select({ value: count() })
          .from(picklistHeaders)
          .where(and(orderScope, eq(picklistHeaders.status, 'ISSUED')))
      : zero,
    permissions.has('picklist.read')
      ? db
          .select({ value: count() })
          .from(picklistHeaders)
          .where(and(orderScope, eq(picklistHeaders.status, 'DOWNLOADED')))
      : zero,
    opts.role === 'admin' && opts.vendorId == null && permissions.has('outbox.read')
      ? db
          .select({ value: count() })
          .from(sapOutbox)
          .where(and((opts.plantId == null ? undefined : eq(sapOutbox.plantId, opts.plantId)), eq(sapOutbox.status, 'FAILED')))
      : zero,
    opts.vendorId == null && permissions.has('queue.write')
      ? db
          .select({ value: sql<number>`count(distinct ${vendorParts.vendorId})` })
          .from(orderQueues)
          .innerJoin(vendorParts, eq(orderQueues.vendorPartId, vendorParts.id))
          .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id))
          .where(
            and(
              eq(orderQueues.status, 'OPEN'),
              lte(orderQueues.cutoffAt, new Date()),
              (opts.plantId == null ? undefined : eq(vendors.plantId, opts.plantId)),
            ),
          )
      : zero,
    opts.vendorId == null && permissions.has('queue.write')
      ? db
          .select({ value: count() })
          .from(orderQueues)
          .innerJoin(vendorParts, eq(orderQueues.vendorPartId, vendorParts.id))
          .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id))
          .where(
            and(
              eq(orderQueues.status, 'OPEN'),
              isNotNull(orderQueues.blockedReason),
              (opts.plantId == null ? undefined : eq(vendors.plantId, opts.plantId)),
            ),
          )
      : zero,
    // Halaman Penerimaan milik warehouse hanya berisi form scan, tanpa daftar untuk dituju.
    opts.vendorId == null && opts.role !== 'warehouse' && permissions.has('receipt.close')
      ? countUnconfirmedReceipts(opts.plantId)
      : 0,
    opts.vendorId == null && permissions.has('picklist.issue')
      ? db
          .select({ value: count(), reference: sql<string | null>`min(${picklistHeaders.publicId})` })
          .from(receiptHeaders)
          .innerJoin(picklistHeaders, eq(receiptHeaders.picklistId, picklistHeaders.id))
          .where(and(eq(receiptHeaders.status, 'CLOSED'), isNotNull(receiptHeaders.recoveryPending),
            (opts.plantId == null ? undefined : eq(receiptHeaders.plantId, opts.plantId))))
      : Promise.resolve([{ value: 0, reference: null }]),
    permissions.has('log.read') ? countOpenErrors() : 0,
  ]);

  const earlyPrint = await canPrintBeforeShipment(db);
  const portal = opts.vendorId != null;
  const items: NavNotification[] = [
    {
      id: 'order-not-downloaded',
      title: earlyPrint ? 'Order Sheet belum diunduh' : 'Order baru menunggu konfirmasi',
      detail: !earlyPrint ? 'Dokumen tersedia setelah supplier mengonfirmasi pengiriman.' : portal
        ? 'Order baru menunggu diunduh dan dicetak.'
        : 'Supplier belum mengunduh dokumen order.',
      href: portal ? '/portal' : '/picklist?status=ISSUED',
      tone: 'warn',
      count: Number(issued[0]?.value ?? 0),
    },
    {
      id: 'shipment-not-confirmed',
      title: 'Pengiriman belum dikonfirmasi',
      detail: portal
        ? 'Order sudah diunduh tetapi belum dikonfirmasi kirim.'
        : 'Supplier sudah mengunduh tetapi belum konfirmasi kirim.',
      href: portal ? '/portal' : '/picklist?status=DOWNLOADED',
      tone: 'warn',
      count: Number(downloaded[0]?.value ?? 0),
    },
    {
      id: 'receipt-not-confirmed',
      title: 'Penerimaan belum dikonfirmasi',
      detail: 'Data penerimaan belum diteruskan ke SAP.',
      href: '/receiving?status=UNCONFIRMED',
      tone: 'warn',
      count: unconfirmed,
    },
    {
      id: 'recovery-not-issued',
      title: 'Recovery belum terbit',
      detail: 'Kekurangan barang belum diminta ke supplier.',
      // Satu per satu: setelah diterbitkan, lonceng menunjuk order berikutnya.
      href: `/picklist/${recoveryPending[0]?.reference ?? ''}`,
      tone: 'danger',
      count: Number(recoveryPending[0]?.value ?? 0),
    },
    {
      id: 'sap-failed',
      title: 'Dokumen SAP gagal',
      detail: 'Periksa pesan galat lalu jalankan retry.',
      href: '/sap?status=FAILED',
      tone: 'danger',
      count: Number(failedSap[0]?.value ?? 0),
    },
    {
      id: 'system-error',
      title: 'Error sistem',
      detail: 'Lihat penyebab dan saran penanganannya.',
      href: '/log',
      tone: 'danger',
      count: systemErrors,
    },
    {
      id: 'queue-ready',
      title: 'Cutoff siap dijalankan',
      detail: `${Number(readyQueue[0]?.value ?? 0)} supplier sudah mencapai waktu cutoff.`,
      href: '/queue',
      tone: 'warn',
      count: Number(readyQueue[0]?.value ?? 0),
    },
    {
      id: 'queue-blocked',
      title: 'Antrean order terblokir',
      detail: 'Antrean perlu diperiksa sebelum Order Sheet dapat diterbitkan.',
      href: '/queue',
      tone: 'danger',
      count: Number(blockedQueue[0]?.value ?? 0),
    },
  ];
  return items.filter((item) => item.count > 0);
}

/** Rentang tanggal kirim untuk daftar internal. Portal tetap mengikuti cakupan statusnya. */
export function picklistMonth(value?: string) {
  const month = typeof value === 'string' && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value) && value !== '9999-12'
    ? value : hariIniJakarta().slice(0, 7);
  const start = month + '-01';
  const next = new Date(start + 'T00:00:00Z');
  next.setUTCMonth(next.getUTCMonth() + 1);
  return { month, start, end: next.toISOString().slice(0, 10) };
}

type PicklistMonth = ReturnType<typeof picklistMonth>;

function deliveryPeriod(period?: PicklistMonth) {
  return period && and(
    gte(picklistHeaders.deliveryDate, period.start),
    lt(picklistHeaders.deliveryDate, period.end),
  );
}

/** Hitungan per status untuk kartu angka di halaman daftar dan portal. */
export async function getPicklistCounts(scope: VendorScope, plantId: number | undefined, period?: PicklistMonth) {
  const db = getDb();
  const where = and(scopeVendor(scope), plantId == null ? undefined : eq(picklistHeaders.plantId, plantId), deliveryPeriod(period));
  const [rows, terlambatRows] = await Promise.all([
    db
      .select({ status: picklistHeaders.status, value: count() })
      .from(picklistHeaders)
      .where(where)
      .groupBy(picklistHeaders.status),
    // Terlambat konfirmasi: tanggal kirim sudah lewat tetapi supplier belum
    // menekan "konfirmasi kirim". Batas tanggalnya dihitung di sini, bukan
    // dengan CONVERT_TZ di MySQL — fungsi itu perlu tabel zona waktu dimuat di
    // server dan gagal senyap kalau tidak ada.
    db
      .select({ value: count() })
      .from(picklistHeaders)
      .where(
        and(
          where,
          isNull(picklistHeaders.shippedAt),
          lt(picklistHeaders.deliveryDate, hariIniJakarta()),
          inArray(picklistHeaders.status, ['ISSUED', 'DOWNLOADED']),
        ),
      ),
  ]);
  const per = (s: PicklistStatus) => rows.find((r) => r.status === s)?.value ?? 0;
  return {
    terbit: per('ISSUED'),
    diunduh: per('DOWNLOADED'),
    // Sedang berjalan di jalan atau baru diterima sebagian — sama-sama "belum
    // beres", jadi dijadikan satu angka.
    jalan: per('SHIPPED') + per('PARTIAL'),
    dikirim: per('SHIPPED'),
    sebagian: per('PARTIAL'),
    selesai: per('COMPLETE') + per('RECOVERED'),
    dibatalkan: per('CANCELLED'),
    terlambat: terlambatRows[0]?.value ?? 0,
  };
}

/** Tanggal hari ini pada jam pabrik, bentuk YYYY-MM-DD untuk kolom DATE. */
function hariIniJakarta(): string {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
}

/** Tambah hari kalender pada nilai DATE tanpa dipengaruhi zona waktu mesin. */
function addCalendarDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** Nomor order seperti orderSheetDisplayNo, supaya nomor recovery bisa dicari persis seperti yang terlihat. */
const orderNoText = sql<string>`case
    when ${picklistHeaders.picklistNo} regexp '^[789][0-9]{11}$'
      then concat(left(${picklistHeaders.picklistNo}, 10), lpad(${picklistHeaders.revision}, 2, '0'))
    when ${picklistHeaders.revision} > 0 and ${picklistHeaders.picklistNo} not like 'claim-%'
      then concat(${picklistHeaders.picklistNo}, ' rev ', ${picklistHeaders.revision})
    else ${picklistHeaders.picklistNo} end`;

export async function listPicklists(
  scope: VendorScope,
  opts: {
    page: number;
    perPage: number;
    plantId: number | undefined;
    status?: PicklistStatus;
    period?: PicklistMonth;
    /** Beberapa status sekaligus, mis. daftar order aktif di portal. */
    statuses?: PicklistStatus[];
    /** Filter per jenis order, mis. hanya order claim. */
    type?: PicklistType;
    /** Nomor order, supplier, PO, atau part. */
    q?: string;
  },
) {
  const db = getDb();
  const cari = opts.q ? pattern(opts.q) : null;
  const where = and(
    scopeVendor(scope),
    (opts.plantId == null ? undefined : eq(picklistHeaders.plantId, opts.plantId)),
    deliveryPeriod(opts.period),
    opts.status ? eq(picklistHeaders.status, opts.status) : undefined,
    opts.type ? eq(picklistHeaders.type, opts.type) : undefined,
    opts.statuses && opts.statuses.length > 0
      ? inArray(picklistHeaders.status, opts.statuses)
      : undefined,
    cari ? or(
      like(orderNoText, cari), like(vendors.name, cari), like(vendors.sapVendorNo, cari),
      inArray(picklistHeaders.id, db.select({ id: picklistLines.picklistId }).from(picklistLines)
        .innerJoin(vendorParts, eq(picklistLines.vendorPartId, vendorParts.id))
        .innerJoin(parts, eq(vendorParts.partId, parts.id))
        .where(or(like(picklistLines.sapPoNo, cari), like(parts.partNo, cari), like(parts.name, cari)))),
    ) : undefined,
  );

  const [rows, totalRows] = await Promise.all([
    db
      .select({
        id: picklistHeaders.id,
        publicId: picklistHeaders.publicId,
        picklistNo: picklistHeaders.picklistNo,
        revision: picklistHeaders.revision,
        type: picklistHeaders.type,
        status: picklistHeaders.status,
        vendorName: vendors.name,
        deliveryDate: picklistHeaders.deliveryDate,
        arrivalTime: picklistHeaders.arrivalTime,
        cycle: picklistHeaders.cycle,
        pdfReadyAt: picklistHeaders.pdfReadyAt,
        downloadedAt: picklistHeaders.downloadedAt,
        shippedAt: picklistHeaders.shippedAt,
        createdAt: picklistHeaders.createdAt,
        lineCount: sql<number>`(select count(*) from ${picklistLines} where ${picklistLines.picklistId} = ${picklistHeaders.id})`,
        hasShippedCards: sql<number>`exists(select 1 from ${picklistLines} where ${picklistLines.picklistId} = ${picklistHeaders.id} and ${picklistLines.usesKanban} and ${picklistLines.boxShipped} > 0)`,
        boxOrdered: sql<number>`(select coalesce(sum(case when ${picklistLines.usesKanban} then ${picklistLines.boxOrdered} else 0 end), 0) from ${picklistLines} where ${picklistLines.picklistId} = ${picklistHeaders.id})`,
      })
      .from(picklistHeaders)
      .innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id))
      .where(where)
      .orderBy(desc(picklistHeaders.id))
      .limit(opts.perPage)
      .offset((opts.page - 1) * opts.perPage),
    db.select({ value: count() }).from(picklistHeaders)
      .innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id)).where(where),
  ]);

  const total = totalRows[0]?.value ?? 0;
  return {
    // COUNT/SUM dari subquery kembali sebagai string di MySQL; dijadikan angka
    // di sini supaya komponen tidak perlu tahu.
    data: rows.map((r) => ({
      ...r,
      lineCount: Number(r.lineCount),
      boxOrdered: Number(r.boxOrdered),
    })),
    meta: {
      page: opts.page,
      perPage: opts.perPage,
      total,
      totalPages: Math.max(1, Math.ceil(total / opts.perPage)),
    },
  };
}

/**
 * Detail satu picklist beserta line-nya. `null` bila nomornya tidak ada —
 * termasuk bila picklist itu milik supplier lain, sehingga menebak nomor tidak
 * membedakan "tidak ada" dari "bukan milikmu".
 */
export async function getPicklistDetail(scope: VendorScope, reference: string, plantId: number | undefined) {
  const db = getDb();
  const [header] = await db
    .select({
      id: picklistHeaders.id,
      publicId: picklistHeaders.publicId,
      picklistNo: picklistHeaders.picklistNo,
      revision: picklistHeaders.revision,
      type: picklistHeaders.type,
      status: picklistHeaders.status,
      vendorName: vendors.name,
      sapVendorNo: vendors.sapVendorNo,
      cutoffAt: picklistHeaders.cutoffAt,
      deliveryDate: picklistHeaders.deliveryDate,
      arrivalTime: picklistHeaders.arrivalTime,
      cycle: picklistHeaders.cycle,
      pdfReadyAt: picklistHeaders.pdfReadyAt,
      downloadedAt: picklistHeaders.downloadedAt,
      shippedAt: picklistHeaders.shippedAt,
      eta: picklistHeaders.eta,
      vehicleNo: picklistHeaders.vehicleNo,
      note: picklistHeaders.note,
      createdAt: picklistHeaders.createdAt,
      receiptCount: sql<number>`(select count(*) from ${receiptHeaders} where ${receiptHeaders.picklistId} = ${picklistHeaders.id})`,
      // F-25: recovery yang gagal terbit saat penerimaan order ini ditutup.
      recoveryReceiptId: sql<string | null>`(select ${receiptHeaders.publicId} from ${receiptHeaders} where ${receiptHeaders.picklistId} = ${picklistHeaders.id} and ${receiptHeaders.status} = 'CLOSED' and ${receiptHeaders.recoveryPending} is not null limit 1)`,
      recoveryError: sql<string | null>`(select json_unquote(json_extract(${receiptHeaders.recoveryPending}, '$.error')) from ${receiptHeaders} where ${receiptHeaders.picklistId} = ${picklistHeaders.id} and ${receiptHeaders.status} = 'CLOSED' and ${receiptHeaders.recoveryPending} is not null limit 1)`,
    })
    .from(picklistHeaders)
    .innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id))
    .where(
      and(picklistReference(reference), (plantId == null ? undefined : eq(picklistHeaders.plantId, plantId)), scopeVendor(scope)),
    )
    .limit(1);
  if (!header) return null;

  const lines = await db
    .select({
      id: picklistLines.id,
      partNo: parts.partNo,
      partName: parts.name,
      backNo: vendorParts.backNo,
      rack: vendorParts.rack,
      boxOrdered: picklistLines.boxOrdered,
      boxShipped: picklistLines.boxShipped,
      boxReceived: picklistLines.boxReceived,
      qtyPerBox: picklistLines.qtyPerBox,
      usesKanban: picklistLines.usesKanban,
      uom: parts.uom,
      pcs: picklistLines.pcs,
      qtyReceived: sql<number>`(select coalesce(sum(rl.PCS_RECEIVED),0) from TT_RECEIPT_L rl
        join TT_RECEIPT_H rh on rh.ID = rl.RECEIPT_ID
        where rl.PICKLIST_LINE_ID = TT_PICKLIST_L.ID and rh.STATUS = 'CLOSED')`,
      sapPoNo: picklistLines.sapPoNo,
      sapPoItem: picklistLines.sapPoItem,
      status: picklistLines.status,
      kanbanCount: sql<number>`(select count(*) from ${kanbans} where ${kanbans.picklistLineId} = ${picklistLines.id} and ${kanbans.status} <> 'CANCELLED')`,
    })
    .from(picklistLines)
    .innerJoin(vendorParts, eq(picklistLines.vendorPartId, vendorParts.id))
    .innerJoin(parts, eq(vendorParts.partId, parts.id))
    .where(eq(picklistLines.picklistId, header.id))
    .orderBy(asc(picklistLines.id));

  return {
    ...header,
    receiptCount: Number(header.receiptCount),
    lines: lines.map((l) => ({ ...l, kanbanCount: Number(l.kanbanCount), qtyReceived: Number(l.qtyReceived) })),
  };
}

/** Dipanggil setelah detail order berhasil dibaca dalam scope pengguna internal. */
export async function getOrderSapDelivery(orderId: number, plantId: number | undefined, docType: 'ORDER' | 'ORDER_CANCEL' = 'ORDER') {
  const [row] = await getDb().select({ status: sapOutbox.status,
    sapDocNumber: sapOutbox.sapDocNumber, lastError: sapOutbox.lastError })
    .from(sapOutbox).where(and(eq(sapOutbox.sourceTable, 'TT_PICKLIST_H'), eq(sapOutbox.sourceId, orderId),
      eq(sapOutbox.docType, docType), plantId == null ? undefined : eq(sapOutbox.plantId, plantId))).limit(1);
  return row ?? null;
}

/**
 * Opsi form order manual: supplier aktif beserta cutoff dan part supplier-nya.
 *
 * KHUSUS layar PPIC. Jangan dipakai ulang di portal: isinya seluruh supplier
 * aktif, dan daftar pesaing ikut terkirim ke browser walaupun tidak dirender.
 *
 * Staging menentukan supplier yang tampil; profil ARES hanya melengkapi
 * kesiapan dan ID untuk penerbitan, tanpa membuat master saat halaman dibaca.
 */
export type OrderPoWindow = { sapPoNo: string; item: string; validFrom: string; validTo: string; openQty: number; remainingPcs: number };

export async function getOrderOptions(now = new Date()) {
  const db = getDb();
  const [vendorRows, cutoffRows, vendorPartRows, source, holidayRows] = await Promise.all([
    db
      .select({ id: vendors.id, name: vendors.name, sapVendorNo: vendors.sapVendorNo, deliveryDays: vendors.deliveryDays })
      .from(vendors)
      .where(and(eq(vendors.isActive, true), eq(vendors.source, 'SAP')))
      .orderBy(asc(vendors.name)),
    db
      .select({
        id: vendorCutoffs.id,
        vendorId: vendorCutoffs.vendorId,
        arrivalTime: vendorCutoffs.arrivalTime,
        workdays: vendorCutoffs.workdays, leadDays: vendorCutoffs.leadDays, holidayShift: vendorCutoffs.holidayShift,
      })
      .from(vendorCutoffs)
      .where(eq(vendorCutoffs.isActive, true)).orderBy(asc(vendorCutoffs.id)),
    db
      .select({
        id: vendorParts.id,
        vendorId: vendorParts.vendorId,
        partId: vendorParts.partId,
        material: parts.sapMaterialNo,
        partNo: parts.partNo,
        partName: parts.name,
        usesKanban: vendorParts.usesKanban,
        uom: parts.uom,
      })
      .from(vendorParts)
      .innerJoin(parts, eq(vendorParts.partId, parts.id))
      .where(and(eq(vendorParts.isActive, true), eq(parts.isActive, true), eq(vendorParts.source, 'SAP'), eq(parts.source, 'SAP')))
      .orderBy(asc(parts.partNo)),
    apiFetch<SupplierOrderStandard[]>('/sap/master/standards'),
    db.select({ date: holidays.date }).from(holidays).where(eq(holidays.isActive, true)),
  ]);

  return source.map((supplier) => {
    const local = vendorRows.find(v => v.sapVendorNo === supplier.id);
    const cutoffs = local ? cutoffRows.filter(c => c.vendorId === local.id) : [];
    const linkedParts = local ? vendorPartRows
      .filter(p => p.vendorId === local.id && supplier.parts.some(part => part.id === `${supplier.id}|${p.material}`))
      .map(part => {
        const live = supplier.parts.find(p => p.id === supplier.id + '|' + part.material)!;
        return { ...part, backNo: live.backNo, qtyPerBox: live.usesKanban ? live.qtyPerKanban : 1,
          usesKanban: live.usesKanban, poWindows: [] as OrderPoWindow[] };
      }) : [];
    const setupIssues: string[] = [];
    const kanbanScope = linkedParts.length ? supplier.parts.filter(part => linkedParts.some(localPart => part.id === `${supplier.id}|${localPart.material}`)) : supplier.parts;
    const missingKanban = kanbanScope.filter(part => part.usesKanban && (part.qtyPerKanban <= 0 || !part.backNo.trim()));
    let suggestedDelivery: { deliveryDate: string; arrivalTime: string } | null = null;
    let scheduleError: string | null = null;
    if (cutoffs[0]) {
      try {
        const suggested = suggestManualDelivery({ ...cutoffs[0], now, deliveryDays: local?.deliveryDays, holidays: holidayRows.map(row => row.date) });
        if (suggested) suggestedDelivery = { deliveryDate: suggested.deliveryDate, arrivalTime: suggested.arrivalTime };
        else scheduleError = 'Jadwal supplier belum menghasilkan tanggal kirim. Periksa pengaturan cutoff dan hari pengiriman.';
      } catch { scheduleError = 'Jadwal supplier belum valid. Periksa pengaturan cutoff dan hari pengiriman.'; }
    }
    if (!local) setupIssues.push('Lengkapi dan simpan pengaturan supplier di Master Data → Supplier.');
    if (!cutoffs.length) setupIssues.push('Tambahkan jadwal di Setting → Cutoff Supplier.');
    if (scheduleError) setupIssues.push(scheduleError);
    if (missingKanban.length) setupIssues.push(`Lengkapi qty per kanban dan back number di menu Kanban untuk: ${missingKanban.slice(0, 3).map(part => part.partNo).join(', ')}${missingKanban.length > 3 ? ` dan ${missingKanban.length - 3} part lainnya` : ''}. Jika tanpa kanban, atur di Part Supplier.`);
    if (!linkedParts.length) {
      if (!supplier.parts.length) setupIssues.push('Supplier belum memiliki pasangan part aktif dari SAP. Lengkapi master part supplier di SAP.');
      else {
        setupIssues.push('Simpan pengaturan pasangan part di Master Data → Part Supplier agar siap digunakan untuk order.');
      }
    }
    return { id: local?.id ?? null, name: supplier.name, sapVendorNo: supplier.sapVendorNo,
      cutoffs, parts: linkedParts, setupIssues, suggestedDelivery,
      preparation: { supplierReady: Boolean(local), cutoffReady: Boolean(suggestedDelivery),
        sourcePartCount: supplier.parts.length, linkedPartCount: linkedParts.length,
        missingKanbanCount: missingKanban.length, kanbanPartCount: kanbanScope.filter(part => part.usesKanban).length } };
  }).sort((a, b) => Number(a.setupIssues.length > 0) - Number(b.setupIssues.length > 0) || a.name.localeCompare(b.name, 'id-ID'));
}

export type OrderOption = Awaited<ReturnType<typeof getOrderOptions>>[number];

/** Supplier dan seluruh part aktifnya untuk pengisian Master Standar Order. */
export async function getOrderStandardOptions() {
  return apiFetch<SupplierOrderStandard[]>('/sap/master/standards');
}

export type OrderStandardOption = Awaited<ReturnType<typeof getOrderStandardOptions>>[number];

/** Nama supplier untuk wordmark portal (PRD §10.2: `ARES · <nama vendor>`). */
export async function getVendorName(vendorId: number): Promise<string | null> {
  const db = getDb();
  const [row] = await db
    .select({ name: vendors.name })
    .from(vendors)
    .where(eq(vendors.id, vendorId))
    .limit(1);
  return row?.name ?? null;
}

// ─── Sesi scan receiving (F-34–F-37) ────────────────────────────────────────

/**
 * Nama tabel/kolom di subquery ditulis eksplisit: di dalam `sql` Drizzle
 * merender kolom luar tanpa nama tabel, dan `PICKLIST_LINE_ID = ID` diam-diam
 * membandingkan dengan ID kanban sendiri (bug yang sudah pernah kejadian di
 * API). Angka scan per sesi datang dari TM_KANBAN.RECEIPT_ID, bukan dari
 * TT_SCAN_EVENT — event menyimpan percobaan, kanban menyimpan keadaan.
 */
const boxScannedExpr = (receiptId: number) =>
  sql<number>`(select count(*) from TM_KANBAN k where k.PICKLIST_LINE_ID = TT_PICKLIST_L.ID and k.RECEIPT_ID = ${receiptId} and k.STATUS = 'RECEIVED')`;

/** Kartu angka halaman penerimaan. "Hari ini" = jam pabrik. */
export async function getReceiptCounts(plantId: number | undefined) {
  const db = getDb();
  const awalHari = new Date(`${hariIniJakarta()}T00:00:00+07:00`);
  const [terbuka, ditutup, box] = await Promise.all([
    db
      .select({ value: count() })
      .from(receiptHeaders)
      .where(and(eq(receiptHeaders.status, 'OPEN'), (plantId == null ? undefined : eq(receiptHeaders.plantId, plantId)))),
    db
      .select({ value: count() })
      .from(receiptHeaders)
      .where(
        and(
          eq(receiptHeaders.status, 'CLOSED'),
          gte(receiptHeaders.closedAt, awalHari),
          (plantId == null ? undefined : eq(receiptHeaders.plantId, plantId)),
        ),
      ),
    db
      .select({
        value: sql<number>`coalesce(sum((select coalesce(sum(rl.BOX_RECEIVED),0) from TT_RECEIPT_L rl where rl.RECEIPT_ID = TT_RECEIPT_H.ID)),0)`,
      })
      .from(receiptHeaders)
      .where(
        and(
          eq(receiptHeaders.status, 'CLOSED'),
          gte(receiptHeaders.closedAt, awalHari),
          (plantId == null ? undefined : eq(receiptHeaders.plantId, plantId)),
        ),
      ),
  ]);
  return {
    terbuka: terbuka[0]?.value ?? 0,
    ditutupHariIni: ditutup[0]?.value ?? 0,
    boxHariIni: Number(box[0]?.value ?? 0),
  };
}

/**
 * Receipt yang sudah ditutup tetapi belum dikonfirmasi, jadi GR-nya belum keluar ke SAP.
 * Claim tidak dikonfirmasi; receipt lama yang GR-nya sudah keluar sebelum ada tombol
 * konfirmasi juga tidak dihitung.
 */
const RECEIPT_UNCONFIRMED = sql`(TT_RECEIPT_H.STATUS = 'CLOSED' and TT_RECEIPT_H.CONFIRMED_AT is null
  and not exists (select 1 from TT_PICKLIST_H p where p.ID = TT_RECEIPT_H.PICKLIST_ID and p.TYPE = 'CLAIM')
  and not exists (select 1 from TT_SAP_OUTBOX so where so.SOURCE_TABLE = 'TT_RECEIPT_H' and so.SOURCE_ID = TT_RECEIPT_H.ID
    and so.DOC_TYPE = 'GR' and so.STATUS in ('PROCESSING', 'STAGED', 'POSTED')))`;

export async function countUnconfirmedReceipts(plantId: number | undefined): Promise<number> {
  const [row] = await getDb().select({ value: count() }).from(receiptHeaders)
    .where(and(RECEIPT_UNCONFIRMED, plantId == null ? undefined : eq(receiptHeaders.plantId, plantId)));
  return row?.value ?? 0;
}

export async function listReceipts(opts: {
  page: number;
  perPage: number;
  plantId: number | undefined;
  status?: ReceiptStatus | 'UNCONFIRMED';
  q?: string;
}) {
  const db = getDb();
  const cari = pattern(opts.q ?? '');
  const search = opts.q ? or(
    like(receiptHeaders.receiptNo, cari),
    inArray(receiptHeaders.picklistId, db.select({ id: picklistHeaders.id }).from(picklistHeaders)
      .innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id))
      .where(or(like(orderNoText, cari), like(vendors.name, cari), like(vendors.sapVendorNo, cari)))),
    inArray(receiptHeaders.picklistId, db.select({ id: picklistLines.picklistId }).from(picklistLines)
      .where(like(picklistLines.sapPoNo, cari))),
  ) : undefined;
  const where = and(
    (opts.plantId == null ? undefined : eq(receiptHeaders.plantId, opts.plantId)),
    search,
    opts.status === 'UNCONFIRMED' ? RECEIPT_UNCONFIRMED
      : opts.status ? eq(receiptHeaders.status, opts.status) : undefined,
  );
  const order = opts.status ? [desc(receiptHeaders.id)] : [desc(eq(receiptHeaders.status, 'OPEN')), desc(receiptHeaders.id)];
  // Batasi sesi sebelum membaca progres kanban dan outbox untuk setiap baris.
  const page = db.select({ id: receiptHeaders.id }).from(receiptHeaders).where(where)
    .orderBy(...order)
    .limit(opts.perPage).offset((opts.page - 1) * opts.perPage).as('receipt_page');
  const [rows, totalRows] = await Promise.all([
    db
      .select({
        id: receiptHeaders.id,
        publicId: receiptHeaders.publicId,
        receiptNo: receiptHeaders.receiptNo,
        status: receiptHeaders.status,
        openedAt: receiptHeaders.createdAt,
        closedAt: receiptHeaders.closedAt,
        picklistId: picklistHeaders.id,
        picklistPublicId: picklistHeaders.publicId,
        picklistNo: picklistHeaders.picklistNo,
        revision: picklistHeaders.revision,
        picklistStatus: picklistHeaders.status,
        vendorName: vendors.name,
        picklistType: picklistHeaders.type,
        grStatus: sapOutbox.status,
        sapDocNumber: sapOutbox.sapDocNumber,
        boxTarget: sql<number>`(select coalesce(sum(case when l.USES_KANBAN then coalesce(l.BOX_SHIPPED, l.BOX_ORDERED) else 0 end),0) from TT_PICKLIST_L l where l.PICKLIST_ID = TT_PICKLIST_H.ID)`,
        boxScanned: sql<number>`(select count(*) from TM_KANBAN k where k.RECEIPT_ID = TT_RECEIPT_H.ID and k.STATUS = 'RECEIVED')`,
        unconfirmed: sql<number>`${RECEIPT_UNCONFIRMED}`,
      })
      .from(page)
      .innerJoin(receiptHeaders, eq(page.id, receiptHeaders.id))
      .innerJoin(picklistHeaders, eq(receiptHeaders.picklistId, picklistHeaders.id))
      .innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id))
      .leftJoin(sapOutbox, and(
        eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'),
        eq(sapOutbox.sourceId, receiptHeaders.id),
        eq(sapOutbox.plantId, receiptHeaders.plantId),
        eq(sapOutbox.docType, 'GR'),
      ))
      .orderBy(...order),
    db.select({ value: count() }).from(receiptHeaders).where(where),
  ]);
  const total = totalRows[0]?.value ?? 0;
  return {
    data: rows.map((r) => ({
      ...r,
      boxTarget: Number(r.boxTarget),
      boxScanned: Number(r.boxScanned),
      unconfirmed: Boolean(Number(r.unconfirmed)),
    })),
    meta: {
      page: opts.page,
      perPage: opts.perPage,
      total,
      totalPages: Math.max(1, Math.ceil(total / opts.perPage)),
    },
  };
}

/**
 * Satu sesi scan beserta progres per line — dipakai layar stasiun (OPEN) dan
 * halaman ringkasan (CLOSED). Bentuk line-nya sama dengan balasan
 * POST /receipts/:id/scan, jadi layar stasiun bisa menimpa baris dari respons
 * tiap scan tanpa memuat ulang.
 */
export async function getReceiptDetail(reference: string, plantId: number | undefined) {
  const db = getDb();
  const [r] = await db
    .select({
      id: receiptHeaders.id,
      publicId: receiptHeaders.publicId,
      receiptNo: receiptHeaders.receiptNo,
      status: receiptHeaders.status,
      openedAt: receiptHeaders.createdAt,
      closedAt: receiptHeaders.closedAt,
      confirmedAt: receiptHeaders.confirmedAt,
      picklistType: picklistHeaders.type,
      note: receiptHeaders.note,
      closedBy: users.name,
      picklistId: picklistHeaders.id,
      picklistPublicId: picklistHeaders.publicId,
      picklistNo: picklistHeaders.picklistNo,
      revision: picklistHeaders.revision,
      picklistStatus: picklistHeaders.status,
      vendorName: vendors.name,
      deliveryDate: picklistHeaders.deliveryDate,
      arrivalTime: picklistHeaders.arrivalTime,
      cycle: picklistHeaders.cycle,
    })
    .from(receiptHeaders)
    .innerJoin(picklistHeaders, eq(receiptHeaders.picklistId, picklistHeaders.id))
    .innerJoin(vendors, eq(picklistHeaders.vendorId, vendors.id))
    .leftJoin(users, eq(receiptHeaders.userId, users.id))
    .where(and(receiptReference(reference), (plantId == null ? undefined : eq(receiptHeaders.plantId, plantId))))
    .limit(1);
  if (!r) return null;

  const [lines, outboxRows, rejectedRows] = await Promise.all([
    db
      .select({
        id: picklistLines.id,
        partNo: parts.partNo,
        partName: parts.name,
        backNo: vendorParts.backNo,
        usesKanban: picklistLines.usesKanban,
        qtyOrdered: picklistLines.pcs,
        qtyPerBox: picklistLines.qtyPerBox,
        uom: parts.uom,
        manualQty: receiptLines.pcsReceived,
        boxOrdered: picklistLines.boxOrdered,
        boxShipped: picklistLines.boxShipped,
        boxReceived: picklistLines.boxReceived,
        status: picklistLines.status,
        boxScanned: boxScannedExpr(r.id),
        pcsReceived: sql<number>`(select coalesce(sum(rl.PCS_RECEIVED),0) from TT_RECEIPT_L rl where rl.PICKLIST_LINE_ID = TT_PICKLIST_L.ID and rl.RECEIPT_ID = ${r.id})`,
      })
      .from(picklistLines)
      .innerJoin(vendorParts, eq(picklistLines.vendorPartId, vendorParts.id))
      .innerJoin(parts, eq(vendorParts.partId, parts.id))
      .leftJoin(receiptLines, and(eq(receiptLines.picklistLineId, picklistLines.id), eq(receiptLines.receiptId, r.id)))
      .where(eq(picklistLines.picklistId, r.picklistId))
      .orderBy(asc(picklistLines.id)),
    // GR ke SAP untuk sesi ini (6.5.3); kosong = worker belum memungutnya.
    db
      .select({
        status: sapOutbox.status,
        sapDocNumber: sapOutbox.sapDocNumber,
        lastError: sapOutbox.lastError,
      })
      .from(sapOutbox)
      .where(
        and(
          eq(sapOutbox.sourceTable, 'TT_RECEIPT_H'),
          eq(sapOutbox.sourceId, r.id),
          eq(sapOutbox.docType, 'GR'),
        ),
      )
      .limit(1),
    // F-39: scan ditolak tetap terhitung setelah layar stasiun dimuat ulang.
    db.select({ code: scanEvents.code }).from(scanEvents)
      .where(and(eq(scanEvents.sessionId, r.id), eq(scanEvents.result, 'REJECTED'))),
  ]);

  return {
    ...r,
    lines: lines.map((l) => ({
      ...l,
      boxScanned: Number(l.boxScanned),
      boxMissing: r.status === 'CLOSED' ? missingBoxes(l) : 0,
      pcsReceived: Number(l.pcsReceived),
    })),
    outbox: outboxRows[0] ?? null,
    rejectedCodes: rejectedRows.map((row) => row.code),
  };
}

export type ReceiptDetail = NonNullable<Awaited<ReturnType<typeof getReceiptDetail>>>;

// ─── Konsumsi MES dan antrean order (F-10–F-12) ───────────────────────────

const pageMeta = ({ page, perPage }: { page: number; perPage: number }, total: number) =>
  ({ page, perPage, total, totalPages: Math.max(1, Math.ceil(total / perPage)) });

type ConsumptionFilter = { q?: string; line?: string; from?: string; to?: string; page: number; perPage: number };

export async function listConsumptions(opts: ConsumptionFilter) {
  const db = getDb();
  const cari = opts.q ? pattern(opts.q) : null;
  const where = and(
    sql`${consumptions.qty} > 0`,
    cari
      ? or(
          like(parts.partNo, cari),
          like(parts.name, cari),
          like(vendors.name, cari),
          like(consumptions.sourceKey, cari),
          sql`exists (select 1 from TM_PARTS p where p.ID = ${consumptions.parentPartId} and (p.PART_NO like ${cari} or p.NAME like ${cari}))`,
        )
      : undefined,
    opts.line ? eq(consumptions.line, opts.line) : undefined,
    opts.from
      ? gte(consumptions.occurredAt, new Date(`${opts.from}T00:00:00+07:00`))
      : undefined,
    opts.to
      ? lt(
          consumptions.occurredAt,
          new Date(new Date(`${opts.to}T00:00:00+07:00`).getTime() + 86_400_000),
        )
      : undefined,
  );
  const [data, totalRows] = await Promise.all([db
    .select({
      id: consumptions.id,
      sourceKey: consumptions.sourceKey,
      sourceRecordKey: consumptions.sourceRecordKey,
      firstConsumptionId: sql<number>`(select min(c.ID) from TT_CONSUMPTION c where c.SOURCE_RECORD_KEY = ${consumptions.sourceRecordKey} and c.QTY > 0)`,
      reversedAt: sql<Date | null>`(select max(c.CREATED_AT) from TT_CONSUMPTION c where c.SOURCE_RECORD_KEY = ${consumptions.sourceRecordKey} and c.QTY < 0)`,
      closedQueueCount: sql<number>`(select count(*) from TT_CONSUMPTION c join TT_ORDER_QUEUE q on q.ID = c.QUEUE_ID where c.SOURCE_RECORD_KEY = ${consumptions.sourceRecordKey} and c.QTY > 0 and q.STATUS = 'CLOSED')`,
      parentPartNo: sql<string>`(select p.PART_NO from TM_PARTS p where p.ID = ${consumptions.parentPartId})`,
      componentPartNo: parts.partNo,
      componentName: parts.name,
      qty: consumptions.qty,
      qtyPerBox: vendorParts.qtyPerBox,
      line: consumptions.line,
      occurredAt: consumptions.occurredAt,
      vendorName: vendors.name,
      cutoffAt: orderQueues.cutoffAt,
    })
    .from(consumptions)
    .innerJoin(parts, eq(consumptions.componentPartId, parts.id))
    .innerJoin(orderQueues, eq(consumptions.queueId, orderQueues.id))
    .innerJoin(vendorParts, eq(orderQueues.vendorPartId, vendorParts.id))
    .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id))
    .where(where)
    .orderBy(desc(consumptions.occurredAt), desc(consumptions.id))
    .limit(opts.perPage)
    .offset((opts.page - 1) * opts.perPage),
  db.select({ value: count() })
    .from(consumptions)
    .innerJoin(parts, eq(consumptions.componentPartId, parts.id))
    .innerJoin(orderQueues, eq(consumptions.queueId, orderQueues.id))
    .innerJoin(vendorParts, eq(orderQueues.vendorPartId, vendorParts.id))
    .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id))
    .where(where)]);
  return { data, meta: pageMeta(opts, totalRows[0]?.value ?? 0) };
}

export async function listConsumptionFailures(opts: ConsumptionFilter) {
  const db = getDb();
  const cari = opts.q ? pattern(opts.q) : null;
  const where = and(
    cari
      ? or(like(mesFailures.partNo, cari), like(mesFailures.error, cari), like(mesFailures.recordId, cari))
      : undefined,
    opts.line ? eq(mesFailures.line, opts.line) : undefined,
    opts.from
      ? gte(mesFailures.occurredAt, new Date(`${opts.from}T00:00:00+07:00`))
      : undefined,
    opts.to
      ? lt(
          mesFailures.occurredAt,
          new Date(new Date(`${opts.to}T00:00:00+07:00`).getTime() + 86_400_000),
        )
      : undefined,
  );
  const [data, totalRows] = await Promise.all([
    db.select().from(mesFailures).where(where).orderBy(desc(mesFailures.id))
      .limit(opts.perPage).offset((opts.page - 1) * opts.perPage),
    db.select({ value: count() }).from(mesFailures).where(where),
  ]);
  return { data, meta: pageMeta(opts, totalRows[0]?.value ?? 0) };
}

const orderPackaging = cache((vendorId?: number) =>
  apiFetch<Record<number, { qtyPerBox: number; backNo: string }>>('/sap/master/order-packaging' + (vendorId ? '?vendorId=' + vendorId : ''))
);

/** Ringkasan antrean OPEN per supplier; detail item dibuka di /queue/[vendorId]. */
export async function listOpenOrderQueueVendors(opts: {
  plantId: number | undefined;
  page: number;
  perPage: number;
  q?: string;
}) {
  const db = getDb();
  const where = and(eq(orderQueues.status, 'OPEN'), (opts.plantId == null ? undefined : eq(vendors.plantId, opts.plantId)),
    opts.q ? or(like(vendors.name, pattern(opts.q)), like(vendors.sapVendorNo, pattern(opts.q))) : undefined);
  const packaging = await orderPackaging();
  const sizes = Object.entries(packaging).filter(([, p]) => p.qtyPerBox > 0);
  const size = sizes.length ? sql`case ${vendorParts.id} ${sql.join(sizes.map(([id, p]) =>
    sql`when ${Number(id)} then ${p.qtyPerBox}`), sql` `)} else 0 end` : sql`0`;
  const nextCutoff = sql<Date>`min(${orderQueues.cutoffAt})`.mapWith(orderQueues.cutoffAt);
  const [rows, ringkasan] = await Promise.all([
    db
      .select({
        vendorId: vendors.id,
        vendorName: vendors.name,
        itemCount: count(),
        manualCount: sql<number>`sum(case when ${vendorParts.usesKanban} then 0 else 1 end)`,
        cutoffCount: sql<number>`count(distinct ${orderQueues.cutoffAt})`,
        totalPcs: sql<number>`coalesce(sum(${orderQueues.pcs} + ${orderQueues.carryOverPcs}), 0)`,
        boxes: sql<number>`coalesce(sum(case when ${vendorParts.usesKanban} then (${orderQueues.pcs} + ${orderQueues.carryOverPcs}) / nullif(${size}, 0) else 0 end), 0)`,
        blockedCount: sql<number>`sum(case when ${orderQueues.blockedReason} is not null or ${size} < 1 then 1 else 0 end)`,
        nextCutoffAt: nextCutoff,
      })
      .from(orderQueues)
      .innerJoin(vendorParts, eq(orderQueues.vendorPartId, vendorParts.id))
      .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id))
      .where(where)
      .groupBy(vendors.id, vendors.name)
      .orderBy(asc(nextCutoff), asc(vendors.name))
      .limit(opts.perPage)
      .offset((opts.page - 1) * opts.perPage),
    db
      .select({
        total: sql<number>`count(distinct ${vendors.id})`,
        items: count(),
        pcs: sql<number>`coalesce(sum(${orderQueues.pcs} + ${orderQueues.carryOverPcs}), 0)`,
        boxes: sql<number>`coalesce(sum(case when ${vendorParts.usesKanban} then (${orderQueues.pcs} + ${orderQueues.carryOverPcs}) / nullif(${size}, 0) else 0 end), 0)`,
      })
      .from(orderQueues)
      .innerJoin(vendorParts, eq(orderQueues.vendorPartId, vendorParts.id))
      .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id))
      .where(where),
  ]);

  const total = Number(ringkasan[0]?.total ?? 0);
  return {
    data: rows.map((row) => ({
      ...row,
      itemCount: Number(row.itemCount),
      manualCount: Number(row.manualCount),
      cutoffCount: Number(row.cutoffCount),
      totalPcs: Number(row.totalPcs),
      boxes: Math.round(Number(row.boxes) * 100) / 100,
      blockedCount: Number(row.blockedCount),
      nextCutoffAt: new Date(row.nextCutoffAt),
    })),
    meta: {
      page: opts.page,
      perPage: opts.perPage,
      total,
      totalPages: Math.max(1, Math.ceil(total / opts.perPage)),
      items: Number(ringkasan[0]?.items ?? 0),
      pcs: Number(ringkasan[0]?.pcs ?? 0),
      boxes: Math.round(Number(ringkasan[0]?.boxes ?? 0) * 100) / 100,
    },
  };
}

/** Supplier dan seluruh item antrean OPEN-nya, tetap dibatasi pabrik user. */
export async function getOpenOrderQueueVendorDetail(vendorId: number, plantId: number | undefined) {
  const db = getDb();
  const [vendor] = await db
    .select({ id: vendors.id, name: vendors.name, sapVendorNo: vendors.sapVendorNo })
    .from(vendors)
    .where(and(eq(vendors.id, vendorId), (plantId == null ? undefined : eq(vendors.plantId, plantId))))
    .limit(1);
  if (!vendor) return null;

  const [packaging, rows, cutoffs] = await Promise.all([
    orderPackaging(vendorId),
    db
      .select({
        id: orderQueues.id,
        vendorPartId: vendorParts.id,
        partNo: parts.partNo,
        partName: parts.name,
        usesKanban: vendorParts.usesKanban,
        uom: parts.uom,
        standardKanban: orderStandards.standardKanban,
        pcs: orderQueues.pcs,
        carryOverPcs: orderQueues.carryOverPcs,
        blockedReason: orderQueues.blockedReason,
        blockedAt: orderQueues.blockedAt,
        cutoffAt: orderQueues.cutoffAt,
        updatedAt: orderQueues.updatedAt,
      })
      .from(orderQueues)
      .innerJoin(vendorParts, eq(orderQueues.vendorPartId, vendorParts.id))
      .innerJoin(parts, eq(vendorParts.partId, parts.id))
      .leftJoin(
        orderStandards,
        and(
          eq(orderStandards.vendorPartId, vendorParts.id),
          eq(orderStandards.isActive, true),
        ),
      )
      .where(
        and(
          eq(orderQueues.status, 'OPEN'),
          eq(vendorParts.vendorId, vendorId),
        ),
      )
      .orderBy(asc(orderQueues.cutoffAt), asc(parts.partNo)),
    db
      .select({ rounding: vendorCutoffs.rounding })
      .from(vendorCutoffs)
      .where(and(eq(vendorCutoffs.vendorId, vendorId), eq(vendorCutoffs.isActive, true))),
  ]);

  return {
    ...vendor,
    cutoffs,
    rows: rows.map(item => ({ ...item,
      backNo: packaging[item.vendorPartId]?.backNo ?? '', qtyPerBox: packaging[item.vendorPartId]?.qtyPerBox ?? 0,
    })).map((row) => ({
      ...row,
      boxes: row.qtyPerBox > 0 ? Math.round(((row.pcs + row.carryOverPcs) / row.qtyPerBox) * 100) / 100 : 0,
      blockedReason: row.qtyPerBox > 0 ? row.blockedReason : `Outbound ${row.pcs + row.carryOverPcs} ${row.uom} sudah masuk. Lengkapi qty dan back number di menu Kanban.`,
    })),
  };
}

/**
 * Semua PO yang berlaku pada satu bulan (F-44) beserta supplier aktif yang
 * belum punya PO. Sisa per item memakai poItemUsage, sama dengan validasi API.
 */
export async function getPoOverview(month: string, vendorId?: string) {
  const params = new URLSearchParams({ month, ...(vendorId ? { supplier: vendorId } : {}) });
  return apiFetch<LivePoOverview>(`/sap/po/live?${params}`);
}

export type CutoffPo = { sapPoNo: string; item: string; openQty: number; remainingPcs: number } | null;

export async function getLiveOrderPo(vendorId: number, deliveryDate: string): Promise<Record<number, OrderPoWindow[]>> {
  if (!Number.isSafeInteger(vendorId) || vendorId < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) throw new Error('Pilih supplier dan tanggal kirim yang valid.');
  const db = getDb();
  const [[vendor], pairs, defaults] = await Promise.all([
    db.select({ code: vendors.sapVendorNo }).from(vendors).where(eq(vendors.id, vendorId)).limit(1),
    db.select({ id: vendorParts.id, partId: vendorParts.partId, material: parts.sapMaterialNo, preferred: vendorParts.poItemDefaultId })
      .from(vendorParts).innerJoin(parts, eq(vendorParts.partId, parts.id)).where(eq(vendorParts.vendorId, vendorId)),
    db.select({ id: poLines.id, no: poHeaders.sapPoNo, item: poLines.item }).from(poLines)
      .innerJoin(poHeaders, eq(poLines.poId, poHeaders.id)).where(eq(poHeaders.vendorId, vendorId)),
  ]);
  if (!vendor?.code) throw new Error('Kode supplier SAP belum tersedia.');
  const live = await getPoOverview(deliveryDate.slice(0, 7), vendor.code);
  const rows = live.items.filter(item => item.isActive).flatMap((item, index) => {
    const pair = pairs.find(p => p.material === item.material);
    return pair ? [{ ...item, partId: pair.partId, sapPoItem: item.item,
      poLineId: defaults.find(p => p.no === item.sapPoNo && p.item === item.item)?.id ?? -(index + 1) }] : [];
  });
  return Object.fromEntries(pairs.map(pair => {
    const choices = [...new Set(rows.map(row => row.sapPoNo))].sort().flatMap(poNo => {
      const choice = pickPoItem(rows.filter(row => row.sapPoNo === poNo), pair.partId, deliveryDate, pair.preferred);
      const picked = choice && rows.find(row => row.poLineId === choice.poLineId);
      return picked ? [{ sapPoNo: picked.sapPoNo, item: picked.item, validFrom: picked.validFrom,
        validTo: picked.validTo, openQty: picked.openQty, remainingPcs: picked.remainingPcs }] : [];
    });
    return [pair.id, choices];
  }));
}

/**
 * Tanggal kirim satu cutoff dan PO yang akan dipakai tiap part supplier beserta
 * sisanya (F-19, F-44). Aturannya sama dengan penerbitan cutoff di API:
 * deliveryForCutoff + pickPoItem + poItemUsage dari paket bersama.
 */
export async function getCutoffPoPreview(vendorId: number, cutoffAt: Date) {
  const db = getDb();
  const [[cutoff], holidayRows, [vendor]] = await Promise.all([
    db.select().from(vendorCutoffs)
      .where(and(eq(vendorCutoffs.vendorId, vendorId), eq(vendorCutoffs.isActive, true))).limit(1),
    db.select({ date: holidays.date }).from(holidays).where(eq(holidays.isActive, true)),
    db.select({ deliveryDays: vendors.deliveryDays }).from(vendors).where(eq(vendors.id, vendorId)).limit(1),
  ]);
  const po: Record<number, CutoffPo> = {};
  const emptyWindows: Record<number, OrderPoWindow[]> = {};
  if (!cutoff) return { delivery: { error: 'Supplier belum punya jadwal cutoff aktif' }, po, poWindows: emptyWindows };
  const delivery = deliveryForCutoff({
    cutoffAt, workdays: cutoff.workdays, leadDays: cutoff.leadDays, arrivalTime: cutoff.arrivalTime,
    holidayShift: cutoff.holidayShift, holidays: holidayRows.map((row) => row.date), deliveryDays: vendor?.deliveryDays,
  });
  if ('error' in delivery) return { delivery, po, poWindows: emptyWindows };
  const poWindows = await getLiveOrderPo(vendorId, delivery.deliveryDate);
  const poNos = [...new Set(Object.values(poWindows).flat().map(row => row.sapPoNo))];
  for (const [id, windows] of Object.entries(poWindows)) po[Number(id)] = poNos.length === 1 ? windows[0] ?? null : null;
  return { delivery, po, poWindows };
}

/** F-13: part aktif supplier yang bisa ditambahkan ke antrean cutoff saat menyiapkan Order Sheet. */
export async function listVendorPartsForOrder(vendorId: number) {
  const packaging = await orderPackaging(vendorId);
  const rows = await getDb()
    .select({
      vendorPartId: vendorParts.id,
      partNo: parts.partNo,
      partName: parts.name,
      usesKanban: vendorParts.usesKanban,
        uom: parts.uom,
      standardKanban: orderStandards.standardKanban,
    })
    .from(vendorParts)
    .innerJoin(parts, eq(vendorParts.partId, parts.id))
    .leftJoin(
      orderStandards,
      and(eq(orderStandards.vendorPartId, vendorParts.id), eq(orderStandards.isActive, true)),
    )
    .where(and(eq(vendorParts.vendorId, vendorId), eq(vendorParts.isActive, true), eq(parts.isActive, true)))
    .orderBy(asc(parts.partNo));
  return rows.map(row => ({ ...row, backNo: packaging[row.vendorPartId]?.backNo ?? '',
    qtyPerBox: packaging[row.vendorPartId]?.qtyPerBox ?? 0 }));
}

// ─── Stok WH (F-41) ─────────────────────────────────────────────────────────

/**
 * Saldo per part = SUM(DELTA_PCS) TT_STOCK_MUTATION (aturan repo 7); tidak ada
 * kolom saldo. Ekuivalen box memakai QTY_PER_BOX part supplier aktif — bila satu
 * part dipasok beberapa supplier dengan kemasan berbeda, dipakai yang terkecil
 * dan supplier lainnya tetap disebut.
 */
/**
 * Saldo stok per part (F-41), satu halaman.
 *
 * Saldo dibaca dari snapshot harian terakhir ditambah mutasi sejak tanggal itu,
 * bukan dengan menjumlahkan seluruh TT_STOCK_MUTATION. Pada 2 juta baris, cara
 * lama makan 0,5–1,2 detik per pembukaan layar dan tabel itu hanya bertambah.
 *
 * Belum ada snapshot sama sekali (pemasangan baru, atau job belum sempat
 * jalan) → otomatis kembali menjumlahkan seluruh riwayat. Angkanya tetap benar,
 * hanya lebih lambat, dan pulih sendiri begitu job harian berjalan.
 */
export async function listStock(opts: {
  plantId: number;
  vendorId?: number;
  q?: string;
  page: number;
  perPage: number;
}) {
  const db = getDb();
  const [snapshotTerakhir] = await db
    .select({ asOf: stockSnapshots.asOf })
    .from(stockSnapshots)
    .where(eq(stockSnapshots.plantId, opts.plantId))
    .orderBy(desc(stockSnapshots.asOf))
    .limit(1);
  const asOf = snapshotTerakhir?.asOf ?? null;
  const sejak = asOf ? new Date(`${asOf}T00:00:00+07:00`) : null;

  const snapshotRows = db
    .select({
      partId: stockSnapshots.partId,
      pcs: stockSnapshots.balancePcs,
      mutations: stockSnapshots.mutationCount,
      lastAt: stockSnapshots.lastAt,
    })
    .from(stockSnapshots)
    .where(and(eq(stockSnapshots.plantId, opts.plantId), asOf ? eq(stockSnapshots.asOf, asOf) : sql`1 = 0`));
  const entries = snapshotRows.unionAll(db
    .select({
      partId: stockMutations.partId,
      pcs: sql<number>`sum(${stockMutations.deltaPcs})`,
      mutations: count(),
      // mapWith: tanpa ini driver memberi teks UTC yang terbaca sebagai jam lokal (mundur 7 jam).
      lastAt: sql<Date | null>`max(${stockMutations.occurredAt})`.mapWith(stockMutations.occurredAt),
    })
    .from(stockMutations)
    .where(
      and(
        eq(stockMutations.plantId, opts.plantId),
        // Batas jam dicatat, sama dengan job snapshot: mutasi terlambat tetap terhitung.
        sejak ? gte(stockMutations.createdAt, sejak) : undefined,
      ),
    )
    .groupBy(stockMutations.partId)).as('stock_entries');
  // UNION ALL menjaga saldo nol dan part baru; agregasi membatasi join ke part yang punya aktivitas stok.
  const balances = db
    .select({
      partId: entries.partId,
      pcs: sql<number>`sum(${entries.pcs})`.as('STOCK_PCS'),
      mutations: sql<number>`sum(${entries.mutations})`.as('STOCK_MUTATIONS'),
      lastAt: sql<Date | null>`max(${entries.lastAt})`.mapWith(stockMutations.occurredAt).as('STOCK_LAST_AT'),
    })
    .from(entries)
    .groupBy(entries.partId)
    .as('stock_balances');

  const pcsExpr = balances.pcs;
  const where = and(
    opts.vendorId
      ? sql`exists (select 1 from TM_VENDOR_PARTS vp where vp.PART_ID = TM_PARTS.ID and vp.VENDOR_ID = ${opts.vendorId})`
      : undefined,
    opts.q ? or(like(parts.partNo, `%${opts.q}%`), like(parts.name, `%${opts.q}%`)) : undefined,
  );

  const dasar = () =>
    db
      .select({
        partId: parts.id,
        partNo: parts.partNo,
        partName: parts.name,
        uom: parts.uom,
        pcs: pcsExpr,
        mutations: balances.mutations,
        lastAt: balances.lastAt,
        qtyPerBox: sql<
          number | null
        >`(select min(vp.QTY_PER_BOX) from TM_VENDOR_PARTS vp where vp.PART_ID = TM_PARTS.ID and vp.IS_ACTIVE = 1)`,
        vendors: sql<
          string | null
        >`(select group_concat(distinct v.NAME order by v.NAME separator ', ') from TM_VENDOR_PARTS vp join TM_VENDOR v on v.ID = vp.VENDOR_ID where vp.PART_ID = TM_PARTS.ID and vp.IS_ACTIVE = 1)`,
      })
      .from(balances)
      .innerJoin(parts, eq(balances.partId, parts.id))
      .where(where);

  const [rows, ringkasan] = await Promise.all([
    dasar()
      .orderBy(asc(parts.partNo))
      .limit(opts.perPage)
      .offset((opts.page - 1) * opts.perPage),
    // Kartu ringkasan menyebut SELURUH hasil filter, bukan halaman yang tampil.
    db
      .select({
        total: count(),
        pcs: sql<number>`coalesce(sum(${pcsExpr}), 0)`,
        negatif: sql<number>`sum(case when ${pcsExpr} < 0 then 1 else 0 end)`,
      })
      .from(balances)
      .innerJoin(parts, eq(balances.partId, parts.id))
      .where(where),
  ]);

  const total = ringkasan[0]?.total ?? 0;
  return {
    data: rows.map((r) => {
      const pcs = Number(r.pcs);
      const qtyPerBox = r.qtyPerBox === null ? null : Number(r.qtyPerBox);
      return {
        ...r,
        pcs,
        mutations: Number(r.mutations),
        qtyPerBox,
        // Ekuivalen box: pembagian biasa, satu desimal cukup untuk dibaca PPIC.
        boxes: qtyPerBox ? Math.round((pcs / qtyPerBox) * 10) / 10 : null,
      };
    }),
    meta: {
      page: opts.page,
      perPage: opts.perPage,
      total,
      totalPages: Math.max(1, Math.ceil(total / opts.perPage)),
      pcs: Number(ringkasan[0]?.pcs ?? 0),
      negatif: Number(ringkasan[0]?.negatif ?? 0),
      asOf,
    },
  };
}

/**
 * Arus stok harian (F-41) untuk grafik: pcs masuk dan keluar per hari Jakarta,
 * lalu saldo akhir hari dihitung mundur dari saldo sekarang (`saldoSekarang`,
 * dari listStock dengan filter yang sama). Masuk/keluar dibedakan dari tanda
 * DELTA_PCS, jadi penyesuaian (ADJUST) ikut di sisi yang sesuai.
 */
export async function getStockTrend(opts: {
  plantId: number;
  vendorId?: number;
  q?: string;
  days: number;
  saldoSekarang: number;
}) {
  const hariIni = hariIniJakarta();
  const awal = addCalendarDays(hariIni, -(opts.days - 1));
  const tanggal = sql<string>`date_format(convert_tz(${stockMutations.occurredAt}, '+00:00', '+07:00'), '%Y-%m-%d')`;
  const rows = await getDb()
    .select({
      tanggal: tanggal.as('TANGGAL'),
      masuk: sql<number>`coalesce(sum(case when ${stockMutations.deltaPcs} > 0 then ${stockMutations.deltaPcs} end), 0)`,
      keluar: sql<number>`coalesce(sum(case when ${stockMutations.deltaPcs} < 0 then -${stockMutations.deltaPcs} end), 0)`,
    })
    .from(stockMutations)
    .innerJoin(parts, eq(parts.id, stockMutations.partId))
    .where(
      and(
        eq(stockMutations.plantId, opts.plantId),
        gte(stockMutations.occurredAt, new Date(`${awal}T00:00:00+07:00`)),
        opts.vendorId
          ? sql`exists (select 1 from TM_VENDOR_PARTS vp where vp.PART_ID = TM_PARTS.ID and vp.VENDOR_ID = ${opts.vendorId})`
          : undefined,
        opts.q ? or(like(parts.partNo, `%${opts.q}%`), like(parts.name, `%${opts.q}%`)) : undefined,
      ),
    )
    .groupBy(sql`TANGGAL`);

  const perHari = new Map(rows.map((r) => [r.tanggal, { masuk: Number(r.masuk), keluar: Number(r.keluar) }]));
  const hari = Array.from({ length: opts.days }, (_, i) => {
    const t = addCalendarDays(awal, i);
    return { tanggal: t, ...(perHari.get(t) ?? { masuk: 0, keluar: 0 }), saldo: 0 };
  });
  // Saldo akhir hari: mulai dari sekarang, mundurkan mutasi hari-hari sesudahnya.
  let saldo = opts.saldoSekarang;
  for (let i = hari.length - 1; i >= 0; i--) {
    hari[i]!.saldo = saldo;
    saldo -= hari[i]!.masuk - hari[i]!.keluar;
  }
  return hari;
}

/** Buku mutasi satu part, terbaru dulu — rujukan dokumen ikut dibawa. */
export async function getStockLedger(partId: number, plantId: number, opts: { q?: string; page: number; perPage: number }) {
  const db = getDb();
  const [part] = await db
    .select({ id: parts.id, partNo: parts.partNo, name: parts.name, uom: parts.uom })
    .from(parts)
    .where(eq(parts.id, partId))
    .limit(1);
  if (!part) return null;
  const milikPart = and(eq(stockMutations.partId, partId), eq(stockMutations.plantId, plantId));
  const cari = opts.q ? pattern(opts.q) : null;
  const where = and(milikPart, cari ? or(
    like(stockMutations.note, cari), like(stockMutations.sloc, cari), like(users.name, cari),
    sql`exists (select 1 from TT_RECEIPT_L rl join TT_RECEIPT_H rh on rh.ID = rl.RECEIPT_ID
      where rl.ID = TT_STOCK_MUTATION.REF_ID and TT_STOCK_MUTATION.REF_TABLE = 'TT_RECEIPT_L' and rh.RECEIPT_NO like ${cari})`,
  ) : undefined);

  const [rows, totalRows, saldoRows, vpRows] = await Promise.all([
    db
      .select({
        id: stockMutations.id,
        sloc: stockMutations.sloc,
        deltaPcs: stockMutations.deltaPcs,
        type: stockMutations.type,
        refTable: stockMutations.refTable,
        refId: stockMutations.refId,
        note: stockMutations.note,
        userName: users.name,
        occurredAt: stockMutations.occurredAt,
        // Receipt asal untuk mutasi RECEIPT: TT_RECEIPT_L → TT_RECEIPT_H.
        receiptId: sql<
          number | null
        >`(select rl.RECEIPT_ID from TT_RECEIPT_L rl where rl.ID = TT_STOCK_MUTATION.REF_ID and TT_STOCK_MUTATION.REF_TABLE = 'TT_RECEIPT_L')`,
        receiptPublicId: sql<
          string | null
        >`(select rh.PUBLIC_ID from TT_RECEIPT_L rl join TT_RECEIPT_H rh on rh.ID = rl.RECEIPT_ID where rl.ID = TT_STOCK_MUTATION.REF_ID and TT_STOCK_MUTATION.REF_TABLE = 'TT_RECEIPT_L')`,
        receiptNo: sql<
          string | null
        >`(select rh.RECEIPT_NO from TT_RECEIPT_L rl join TT_RECEIPT_H rh on rh.ID = rl.RECEIPT_ID where rl.ID = TT_STOCK_MUTATION.REF_ID and TT_STOCK_MUTATION.REF_TABLE = 'TT_RECEIPT_L')`,
      })
      .from(stockMutations)
      .leftJoin(users, eq(stockMutations.userId, users.id))
      .where(where)
      .orderBy(desc(stockMutations.occurredAt), desc(stockMutations.id))
      .limit(opts.perPage)
      .offset((opts.page - 1) * opts.perPage),
    db.select({ value: count() }).from(stockMutations).leftJoin(users, eq(stockMutations.userId, users.id)).where(where),
    db
      .select({ pcs: sql<number>`coalesce(sum(${stockMutations.deltaPcs}), 0)`, mutations: count() })
      .from(stockMutations)
      .where(milikPart),
    db
      .select({
        vendorName: vendors.name,
        qtyPerBox: vendorParts.qtyPerBox,
        backNo: vendorParts.backNo,
      })
      .from(vendorParts)
      .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id))
      .where(and(eq(vendorParts.partId, partId), eq(vendorParts.isActive, true)))
      .orderBy(asc(vendors.name)),
  ]);

  const pcs = Number(saldoRows[0]?.pcs ?? 0);
  const qtyPerBox = vpRows.length ? Math.min(...vpRows.map((v) => v.qtyPerBox)) : null;
  return {
    part,
    pcs,
    qtyPerBox,
    boxes: qtyPerBox ? Math.round((pcs / qtyPerBox) * 10) / 10 : null,
    vendorParts: vpRows,
    mutationCount: saldoRows[0]?.mutations ?? 0,
    meta: pageMeta(opts, totalRows[0]?.value ?? 0),
    mutations: rows.map((r) => ({
      ...r,
      receiptId: r.receiptId === null ? null : Number(r.receiptId),
    })),
  };
}

/**
 * Vendor part milik satu supplier, untuk portal (aturan repo 9: vendorId dari
 * sesi ikut di WHERE, bukan hanya menyembunyikan menu). Hanya baris aktif —
 * yang dinonaktifkan PPIC bukan urusan supplier lagi.
 */
export async function listVendorPartsForVendor(vendorId: number, opts: { q?: string; page: number; perPage: number }) {
  const db = getDb();
  const cari = opts.q ? pattern(opts.q) : null;
  const where = and(
    eq(vendorParts.vendorId, vendorId), eq(vendorParts.isActive, true), eq(vendorParts.source, 'SAP'),
    cari ? or(like(parts.partNo, cari), like(parts.name, cari), like(vendorParts.backNo, cari),
      like(vendorParts.rack, cari), like(vendorParts.boxType, cari)) : undefined,
  );
  const [data, totalRows] = await Promise.all([db
    .select({
      id: vendorParts.id,
      partNo: parts.partNo,
      partName: parts.name,
      uom: parts.uom,
      qtyPerBox: vendorParts.qtyPerBox,
      backNo: vendorParts.backNo,
      rack: vendorParts.rack,
      boxType: vendorParts.boxType,
      updatedAt: vendorParts.updatedAt,
    })
    .from(vendorParts)
    .innerJoin(parts, eq(vendorParts.partId, parts.id))
    .where(where)
    .orderBy(asc(parts.partNo))
    .limit(opts.perPage)
    .offset((opts.page - 1) * opts.perPage),
  db.select({ value: count() }).from(vendorParts).innerJoin(parts, eq(vendorParts.partId, parts.id)).where(where)]);
  return { data, meta: pageMeta(opts, totalRows[0]?.value ?? 0) };
}

export type VendorPartRow = Awaited<ReturnType<typeof listVendorPartsForVendor>>['data'][number];
