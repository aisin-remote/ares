'use client';

import { useState } from 'react';
import { useFeedback } from '../ui/feedback-provider';
import { unduhSetelahSiap } from './download-ready';
import { useRouter } from 'next/navigation';
import { FileDown, FileSpreadsheet, Loader2, QrCode, Truck } from 'lucide-react';
import { cn } from '../ui/cn';

/** Dokumen diunduh satu per satu hanya ketika dipilih pengguna. */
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
  deliverySheet?: boolean;
  ukuran?: 'sm' | 'md';
}) {
  const [loading, setLoading] = useState<'kanban' | 'delivery' | null>(null);
  const feedback = useFeedback();
  const router = useRouter();
  const muatUlang = () => window.setTimeout(() => router.refresh(), 1500);
  const dasar = ukuran === 'sm' ? 'h-9 px-3.5 text-[13px] gap-1.5' : 'h-11 px-5 text-[14px] gap-2';
  const pil = 'inline-flex items-center rounded-full font-semibold transition-colors';
  const garis = `${pil} border border-line bg-card hover:border-ink`;

  async function download(kind: 'kanban' | 'delivery') {
    if (loading) return;
    setLoading(kind);
    try {
      if (await unduhSetelahSiap('/api/picklist/' + picklistId + '/' + kind)) router.refresh();
      else feedback.info('Dokumen belum tersedia', 'Coba lagi setelah PDF selesai dibuat.');
    } finally {
      setLoading(null);
    }
  }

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
      {deliverySheet && (
        <button type="button" disabled={!!loading} className={cn(garis, dasar)} onClick={() => download('delivery')}>
          {loading === 'delivery' ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Truck className="size-4" aria-hidden />}
          Delivery Sheet PDF
        </button>
      )}
      {kanban && (
        <button type="button" disabled={!!loading} className={cn(garis, dasar)} onClick={() => download('kanban')}>
          {loading === 'kanban' ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <QrCode className="size-4" aria-hidden />}
          Kanban PDF
        </button>
      )}
      <a href={`/api/picklist/${picklistId}/csv`} onClick={muatUlang} className={cn(garis, dasar)}>
        <FileSpreadsheet className="size-4" aria-hidden />
        CSV
      </a>
      <a href={`/api/picklist/${picklistId}/pdf`} onClick={muatUlang} className={cn(garis, dasar)}>
        <FileDown className="size-4" aria-hidden />
        Order Sheet PDF
      </a>
    </span>
  );
}
