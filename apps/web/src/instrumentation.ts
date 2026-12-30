import type { Instrumentation } from 'next';
import { describeError } from '@ares/domain';

/**
 * F-55: halaman yang gagal dibuka ikut masuk Log Sistem.
 *
 * Koneksi DB web hanya bisa membaca, jadi error dititipkan ke API memakai sesi
 * pengguna yang mengalaminya. Tanpa sesi atau saat API mati, cukup di konsol.
 */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  const cookie = [request.headers.cookie ?? ''].flat().join('; ');
  const token = /(?:^|;\s*)(?:__Host-)?ares_token=([^;]+)/.exec(cookie)?.[1];
  if (!token) return;
  const { message, detail } = describeError(error);
  const digest = (error as { digest?: unknown } | null)?.digest;
  await fetch(`${process.env.API_URL ?? 'http://127.0.0.1:3001'}/system-logs/web`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      // Pola route, bukan alamat lengkap: ID dokumen dan isi query tidak ikut.
      path: (context.routePath.replace(/\/\([^)]+\)/g, '').replace(/\/page$/, '') || '/').slice(0, 200),
      message: message || 'Halaman gagal dibuka',
      // Kode ini juga tampil di layar pengguna, jadi laporannya bisa dicari.
      detail: [digest ? `Kode error: ${String(digest).slice(0, 100)}` : null, detail].filter(Boolean).join('\n').slice(0, 4000) || null,
    }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
};
