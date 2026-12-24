'use client';

import { useState } from 'react';
import { useFeedback } from '../ui/feedback-provider';
import { unduhSetelahSiap } from './download-ready';
import { useRouter } from 'next/navigation';
import { FileDown, FileSpreadsheet, Loader2, QrCode, Truck } from 'lucide-react';
import { cn } from '../ui/cn';

/**
 * Tautan unduh Order Sheet, Kanban, CSV, dan — setelah konfirmasi kirim —
 * Delivery Sheet yang barcode-nya discan gudang saat barang datang (F-30, F-34).
 *
 * Tautan biasa, bukan tombol: komponen Button menerima ikon berupa fungsi dan
 * hanya boleh dipanggil dari komponen klien, sedangkan unduhan justru paling
 * baik sebagai `<a>` — klik kanan "simpan sebagai" dan buka di tab baru tetap
 * bekerja seperti yang diharapkan orang.
 *
 * Unduhan PERTAMA oleh supplier menandai picklist DOWNLOADED (F-29); yang
 * melakukannya API, bukan layar ini. Setelah klik, halaman dimuat ulang supaya
 * form konfirmasi kirim langsung muncul.
 * ponytail: jeda tetap 1,5 detik — API menandai sebelum file dikirim, jadi
 * cukup untuk koneksi normal. Bila jaringan pabrik lambat, ganti dengan polling status.
 */
export function UnduhDokumen({
  picklistId,
  siap,
  kanban,
  deliverySheet = false,
  ukuran = 'md',
}: {
  picklistId: string;
  /** PDF baru ada setelah worker selesai merender (F-27). */
  siap: boolean;
  kanban: boolean;
  /**
   * Order sudah dikonfirmasi kirim. Delivery Sheet dirender worker sesudahnya;
   * ponytail: tidak ada penanda siap, jadi klik dalam detik pertama dijawab
   * pesan "belum selesai dibuat" dari API. Tambah kolom siap bila itu mengganggu.
   */
  deliverySheet?: boolean;
  ukuran?: 'sm' | 'md';
}) {
  const [loading, setLoading] = useState(false);
  const feedback = useFeedback();
  const router = useRouter();
  const muatUlang = () => window.setTimeout(() => router.refresh(), 1500);
  const dasar = ukuran === 'sm' ? 'h-9 px-3.5 text-[13px] gap-1.5' : 'h-11 px-5 text-[14px] gap-2';
  const pil = 'inline-flex items-center rounded-full font-semibold transition-colors';
  const garis = `${pil} border border-line bg-card hover:border-ink`;

  if (!siap) {
    return (
      <span className={cn(garis, 'text-ink-muted', dasar)}>
        <Loader2 className="size-4 animate-spin" strokeWidth={2} aria-hidden />
        PDF sedang dibuat…
      </span>
    );
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {deliverySheet ? (
        <a href={`/api/picklist/${picklistId}/delivery`} className={cn(garis, dasar)}>
          <Truck className="size-4" strokeWidth={2} aria-hidden />
          Delivery Sheet PDF
        </a>
      ) : null}
      <a
        href={`/api/picklist/${picklistId}/pdf`}
        onClick={muatUlang}
        className={cn(pil, 'bg-accent text-white hover:bg-accent-soft', dasar)}
      >
        <FileDown className="size-4" strokeWidth={2} aria-hidden />
        Order Sheet PDF
      </a>
      {kanban && <button type="button" disabled={loading} className={cn(garis, dasar)}
        onClick={async () => {
          setLoading(true);
          try {
            if (await unduhSetelahSiap('/api/picklist/' + picklistId + '/kanban')) router.refresh();
            else feedback.info('Kanban belum tersedia', 'Perbarui halaman dan coba lagi setelah PDF selesai dibuat.');
          } finally {
            setLoading(false);
          }
        }}>
        {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <QrCode className="size-4" aria-hidden />}
        {loading ? 'Menyiapkan kanban...' : 'Kanban PDF'}
      </button>}
      <a href={`/api/picklist/${picklistId}/csv`} onClick={muatUlang} className={cn(garis, dasar)}>
        <FileSpreadsheet className="size-4" strokeWidth={2} aria-hidden />
        CSV
      </a>
    </span>
  );
}
