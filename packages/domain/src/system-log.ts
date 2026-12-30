import { describeOrderActivity } from './order-activity';

/**
 * F-54/F-55: teks dan aturan Log Sistem.
 *
 * Dibaca admin yang tidak selalu orang IT, jadi tiap error punya nama proses
 * dan saran dengan bahasa biasa. Pesan aslinya tetap ada sebagai detail teknis.
 */

type Data = Record<string, unknown>;
const data = (value: unknown): Data =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : {};
const angka = (value: unknown) => (typeof value === 'number' ? value : 0);
const teks = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** Nama job di apps/api/src/queue/queue.constants.ts → nama proses dan menu terkait. */
const PROCESSES: Record<string, { label: string; href?: string }> = {
  'run-cutoff': { label: 'Terbitkan order dari antrean', href: '/queue' },
  'mes-sync': { label: 'Ambil data konsumsi', href: '/consumption' },
  'sap-sync-po': { label: 'Tarik PO dari SAP', href: '/po' },
  'sap-sync-master': { label: 'Tarik data supplier dan part', href: '/master/parts' },
  'collect-sap-outbox': { label: 'Siapkan data untuk SAP', href: '/sap' },
  'flush-sap-outbox': { label: 'Kirim data ke SAP', href: '/sap' },
  'sap-run-vb': { label: 'Kirim penerimaan ke SAP', href: '/sap' },
  'render-kanban': { label: 'Buat PDF kanban' },
  'render-pdf': { label: 'Buat PDF Order Sheet' },
  'render-delivery-sheet': { label: 'Buat PDF Delivery Sheet' },
  'send-notification': { label: 'Kirim email Order Sheet' },
  'notify-vendor-part': { label: 'Kirim email perubahan part' },
  'send-login-otp': { label: 'Kirim kode login' },
  'send-reminder': { label: 'Kirim pengingat ke supplier' },
  'snapshot-stock': { label: 'Hitung stok harian', href: '/stock' },
  'clean-system-log': { label: 'Hapus log lama' },
};

/** Potongan alamat (API maupun halaman) atau nama service → nama menu yang dikenal pengguna. */
const AREAS: Array<[RegExp, string]> = [
  [/^auth|^login|^register/i, 'Login'],
  [/^picklist|^document/i, 'Order Sheet'],
  [/^receipt|^receiving|^scan/i, 'Receiving'],
  [/^sap/i, 'Pengiriman SAP'],
  [/^po(\b|$)/i, 'PO Supplier'],
  [/^master/i, 'Master Data'],
  [/^order-queue|^queue|^cutoff/i, 'Antrean Order'],
  [/^consumption|^mes/i, 'Konsumsi'],
  [/^stock/i, 'Stok WH'],
  [/^report/i, 'Laporan'],
  [/^setting/i, 'Setting'],
  [/^portal/i, 'Portal supplier'],
  [/^display/i, 'Monitor receiving'],
  [/^dashboard/i, 'Dashboard'],
  [/^system-log|^log\b/i, 'Log Sistem'],
  [/^notify/i, 'Email'],
  [/^redis/i, 'Antrean proses'],
  [/^realtime/i, 'Pembaruan layar otomatis'],
];

/** `source` = nama job, `api`/`web` (letaknya di `path`), atau nama service. */
export function logProcess(source: string, path?: string | null): { label: string; href?: string } {
  const job = PROCESSES[source];
  if (job) return job;
  const target = (source === 'api' || source === 'web' ? path ?? '' : source)
    .replace(/^[A-Z]+ /, '').replace(/^\//, '');
  const area = AREAS.find(([pattern]) => pattern.test(target))?.[1];
  if (source === 'web') return { label: area ? `Halaman ${area}` : 'Halaman ARES' };
  return { label: area ?? 'Sistem ARES' };
}

const ADVICE: Array<[RegExp, string]> = [
  [/redis|valkey|:6379\b/i, 'Antrean proses di server mati. Minta IT menyalakan Valkey.'],
  [/koneksi ke sap|staging/i, 'ARES belum bisa terhubung ke SAP. Cek jaringan server, lalu ulangi prosesnya.'],
  [/EAUTH|invalid login|\b535\b/i, 'Server email menolak login ARES. Cek akun email pengirim.'],
  [/\b55[0-4]\b|penerima gagal|belum punya akun/i, 'Cek email akun supplier di menu User & Peran, lalu kirim ulang.'],
  [/deadlock|lock wait/i, 'Data sedang dipakai proses lain. Biasanya cukup diulang.'],
  [/ER_NO_SUCH_TABLE|ER_BAD_FIELD|unknown column/i, 'Database belum sesuai versi aplikasi. Minta IT menjalankan migrasi.'],
  [/ENOSPC/i, 'Penyimpanan server penuh. Minta IT mengosongkan ruang.'],
  [/ENOENT|EACCES|EPERM/i, 'File di server tidak bisa dibuka. Minta IT cek folder penyimpanan.'],
  [/ECONN|ETIMEDOUT|ESOCKET|ENOTFOUND|EHOSTUNREACH|fetch failed|timeout|aborted/i,
    'Server tujuan tidak bisa dihubungi. Cek jaringan, lalu ulangi.'],
];

/** Langkah pertama yang bisa dilakukan; pola teknis dicocokkan dari pesan dan detailnya. */
export function logAdvice(source: string, message: string, detail?: string | null): string {
  const known = ADVICE.find(([pattern]) => pattern.test(message))?.[1]
    ?? ADVICE.find(([pattern]) => pattern.test(detail?.split('\n', 1)[0] ?? ''))?.[1];
  if (known) return known;
  const menu = PROCESSES[source]?.href;
  return menu ? 'Buka menu terkait untuk melihat data yang bermasalah.'
    : 'Coba ulangi. Bila terjadi lagi, kirim detail teknisnya ke IT.';
}

/** Buang kredensial dan alamat email; log dibaca di browser dan disimpan 90 hari. */
export function redactLog(text: string): string {
  return text
    .replace(/\/\/[^/\s@]+@/g, '//***@')
    .replace(/[\w.+-]+@([\w-]+\.[\w.-]+)/g, '***@$1')
    .replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, '***')
    .replace(/\b(password|passwd|pwd|secret|token|otp|api[_-]?key|authorization)(["']?\s*[:=]\s*)(?:bearer\s+)?("[^"]*"|'[^']*'|[^\s,;)]+)/gi, '$1$2***');
}

/**
 * Pesan dan jejak yang aman disimpan dari sebuah error.
 *
 * Drizzle membungkus error database: pesan luarnya memuat SQL beserta nilainya
 * (bisa hash password atau email). Karena itu yang dipakai pesan paling dalam,
 * dan dari stack hanya diambil letak kodenya.
 */
export function describeError(error: unknown): { message: string; detail: string | null } {
  const chain: Error[] = [];
  for (let current = error; current instanceof Error && chain.length < 5; current = current.cause) chain.push(current);
  const root = chain.at(-1);
  if (!root) return { message: redactLog(String(error)).slice(0, 500), detail: null };
  const { code, errors } = root as Error & { code?: unknown; errors?: unknown };
  const inner = Array.isArray(errors) && errors[0] instanceof Error ? errors[0].message : '';
  const raw = /^failed query/i.test(root.message) ? 'Perintah ke database gagal' : root.message || inner || root.name;
  const tag = typeof code === 'string' && !raw.includes(code) ? ` (${code})` : '';
  const stack = (chain[0]!.stack ?? '').split('\n').filter((line) => /^\s+at /.test(line)).slice(0, 10).join('\n');
  return { message: redactLog(raw.replace(/\s+/g, ' ').trim() + tag).slice(0, 500), detail: stack || null };
}

/** Error yang sama digabung walaupun nomor dokumen atau jumlahnya berbeda. */
export const logGroup = (message: string) => message.replace(/\d+/g, '#');

export interface JobOutcome {
  /** Prosesnya jalan, tetapi ada data yang bermasalah. */
  problem?: string;
  /** Hasil yang layak dicatat. Proses rutin tanpa hasil tidak dicatat. */
  note?: string;
  detail?: string;
  /** Benar bila error lama proses ini boleh dianggap pulih. */
  recovered: boolean;
}

const daftar = (rows: unknown, line: (row: Data) => string) =>
  Array.isArray(rows) && rows.length ? rows.slice(0, 20).map((row) => line(data(row))).join('\n') : undefined;

/** Membaca hasil job: banyak proses selesai "berhasil" padahal sebagian datanya gagal. */
export function describeJobResult(job: string, result: unknown): JobOutcome {
  const r = data(result);
  switch (job) {
    case 'sap-sync-po': {
      // Jadwal harian di luar tanggal tarik dan pratinjau belum membuktikan PO sudah masuk.
      if (r.skipped || r.preview === true) return { recovered: false };
      const failed = angka(r.failed);
      return {
        problem: failed ? `${failed} item PO bulan ${teks(r.month)} gagal ditarik` : undefined,
        note: angka(r.imported) ? `${angka(r.imported)} item PO bulan ${teks(r.month)} masuk ke ARES` : undefined,
        detail: daftar(r.issues, (row) => `PO ${row.poNo}: ${row.reason}`),
        recovered: !failed,
      };
    }
    case 'sap-sync-master': {
      if (r.preview === true) return { recovered: false };
      const [supplier, part] = [data(r.vendors), data(r.parts)];
      return {
        note: `Supplier ${angka(supplier.created)} baru, ${angka(supplier.updated)} berubah. `
          + `Part ${angka(part.created)} baru, ${angka(part.updated)} berubah.`,
        detail: daftar(r.issues, (row) => `${row.key}: ${row.reason}`),
        recovered: true,
      };
    }
    case 'mes-sync': {
      const failures = Array.isArray(r.failures) ? r.failures.length : 0;
      return failures ? {
        problem: `${failures} data konsumsi belum bisa dipakai`,
        detail: daftar(r.failures, (row) => `${row.id}: ${row.error}`),
        recovered: false,
      } : { recovered: true };
    }
    case 'flush-sap-outbox': {
      const waiting = data(r.belumMasuk);
      const total = angka(waiting.total);
      const [sent, posted] = [angka(r.terkirim), angka(data(r.gr).posted)];
      return {
        problem: total ? `${total} dokumen belum masuk SAP` : undefined,
        note: [sent ? `${sent} dokumen dikirim ke SAP` : null, posted ? `${posted} penerimaan berhasil di SAP` : null]
          .filter(Boolean).join('. ') || undefined,
        detail: total ? daftar(waiting.contoh, (row) => `${row.dokumen}: ${row.alasan ?? '-'}`) : undefined,
        recovered: !total,
      };
    }
    case 'sap-run-vb': {
      const rows = Array.isArray(result) ? result.map(data) : [];
      const failed = rows.filter((row) => row.error);
      const sent = rows.filter((row) => row.sapDocNumber);
      return {
        problem: failed.length ? `${failed.length} penerimaan gagal dikirim ke SAP` : undefined,
        note: sent.length ? `${sent.length} penerimaan berhasil di SAP` : undefined,
        detail: daftar(rows, (row) => `${row.pds}: ${row.error ?? `nomor SAP ${row.sapDocNumber}`}`),
        // Kiriman berikutnya bisa berisi penerimaan lain, jadi yang gagal harus diselesaikan orang.
        recovered: false,
      };
    }
    case 'run-cutoff': {
      const issued = angka(r.created);
      return { note: issued ? `${issued} Order Sheet terbit dari antrean` : undefined, recovered: issued > 0 };
    }
    case 'send-notification': {
      const problem = teks(r.problem) ?? undefined;
      return {
        problem,
        note: r.sent === true ? `Email terkirim ke ${angka(r.recipients)} alamat` : undefined,
        recovered: !problem,
      };
    }
    case 'send-reminder':
      return { note: angka(r.processed) ? `${angka(r.processed)} pengingat dikirim ke supplier` : undefined, recovered: true };
    case 'snapshot-stock':
      return { note: angka(r.dates) ? `Stok ${angka(r.plants)} pabrik selesai dihitung` : undefined, recovered: true };
    default:
      return { recovered: true };
  }
}

/** Satu aksi bisa menulis ribuan jejak per baris; ringkasannya sudah ada di jejak lain. */
export const HIDDEN_ACTIVITIES = ['SYNC_SAP', 'CUTOFF_CLOSE', 'STAGING_MASTER_LINK', 'STAGING_MASTER_EXCLUDED'];

const ENTITIES: Record<string, string> = {
  TT_PICKLIST_H: 'Order Sheet', TT_RECEIPT_H: 'Receiving', TT_ORDER_QUEUE: 'Antrean order',
  TT_CONSUMPTION: 'Konsumsi', TT_SAP_OUTBOX: 'Dokumen SAP', SAP_VB: 'Penerimaan ke SAP',
  TM_SETTING: 'Kebijakan', 'SAP.TM_KANBAN': 'Kanban', stock: 'Stok WH', bom: 'BOM',
  vendors: 'Supplier', parts: 'Part', vendorParts: 'Part supplier', orderStandards: 'Standar order',
  vendorCutoffs: 'Cutoff supplier', holidays: 'Hari libur', users: 'Akun',
};

const ACTIONS: Record<string, string> = {
  CREATE: 'ditambahkan', UPDATE: 'diubah', ACTIVATE: 'diaktifkan', DEACTIVATE: 'dinonaktifkan',
  RESET_PASSWORD: 'diganti password-nya', UPDATE_BY_VENDOR: 'diubah oleh supplier', IMPORT: 'diunggah',
  ADJUST: 'disesuaikan', ADD_PART: 'ditambah part', RETURN_CANCELLED: 'dikembalikan setelah order batal',
  CUTOFF_BLOCKED: 'tertahan saat cutoff', REVERSE: 'dibatalkan', RETRY: 'dikirim ulang', HOLD: 'ditahan',
  RUN_VB: 'dikirim', CONFIRM: 'dikonfirmasi', MANUAL_QTY: 'diisi manual', RECEIVE_CLAIM: 'claim diterima',
  CREATE_CLAIM: 'claim dibuat', SELF_REGISTER_PENDING: 'baru mendaftar',
  KANBAN_QTY_REQUEST: 'akan diubah', STAGING_KANBAN_QTY: 'diubah',
};

export const activityEntityLabel = (entity: string) => ENTITIES[entity] ?? 'Data lain';

/** Kalimat aktivitas untuk admin; memakai ringkasan order yang sama dengan timeline order. */
export function describeActivity(entity: string, action: string, before: unknown, after: unknown) {
  const order = describeOrderActivity(entity, action, before, after);
  if (order) return order;
  const next = data(after);
  return {
    title: `${activityEntityLabel(entity)} ${ACTIONS[action] ?? 'diproses'}`,
    detail: teks(next.reason) ?? teks(next.blockedReason) ?? teks(next.note) ?? teks(next.error),
  };
}

export interface FieldChange { field: string; before: string; after: string }

/** Kolom yang benar-benar berubah, tanpa data rahasia dan kolom teknis. */
export function changedFields(before: unknown, after: unknown): FieldChange[] {
  if (!before || !after) return [];
  const [old, next] = [data(before), data(after)];
  const show = (value: unknown) => value === null || value === undefined || value === '' ? 'kosong'
    : value === true ? 'ya' : value === false ? 'tidak' : String(value);
  return Object.keys(next).filter((key) => key in old
    && !/(password|secret|token|hash)/i.test(key) && !/^(id|createdAt|updatedAt|syncedAt)$/.test(key)
    && [old[key], next[key]].every((value) => value === null || typeof value !== 'object')
    && show(old[key]) !== show(next[key]))
    .map((field) => ({ field, before: show(old[field]).slice(0, 80), after: show(next[field]).slice(0, 80) }));
}
