/** Nomor halaman dari alamat; isi yang tidak masuk akal kembali ke halaman 1. */
export function pageNumber(value: unknown): number {
  return Math.min(10_000, Math.max(1, Math.trunc(Number(value)) || 1));
}

/** Kata cari dari alamat. Parameter yang ditulis dua kali datang sebagai array dan diabaikan. */
export function searchText(value: unknown, maxLength = 100): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

/**
 * Satu halaman dari daftar yang sudah ada di memori server: PO live SAP, isi satu
 * order, atau laporan yang totalnya memang harus dihitung dari semua baris.
 * Daftar yang dibaca langsung dari tabel memakai LIMIT/OFFSET, bukan fungsi ini.
 */
export function paginate<T>(rows: readonly T[], page: number, perPage = 25) {
  const totalPages = Math.max(1, Math.ceil(rows.length / perPage));
  const current = Math.min(page, totalPages);
  return {
    data: rows.slice((current - 1) * perPage, current * perPage),
    meta: { page: current, perPage, total: rows.length, totalPages },
  };
}

/** Cocok bila salah satu isian memuat kata cari; tanpa kata cari semuanya cocok. */
export function matchesSearch(q: string, ...values: ReadonlyArray<string | null | undefined>): boolean {
  const term = q.toLowerCase();
  return !term || values.some((value) => value?.toLowerCase().includes(term));
}
