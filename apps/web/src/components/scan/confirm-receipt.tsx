'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { confirmReceiptAction } from '@/app/(app)/receiving/actions';
import { useFeedback } from '../ui/feedback-provider';

export function ConfirmReceipt({ id, confirmedAt, canConfirm, receivedSummary }: {
  id: string; confirmedAt: string | null; canConfirm: boolean; receivedSummary: string;
}) {
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const feedback = useFeedback();
  const confirmed = confirmedAt ?? savedAt;
  function confirm() {
    setError(null);
    startTransition(async () => {
      const result = await confirmReceiptAction(id);
      if ('error' in result) { setError(result.error); return; }
      setSavedAt(result.confirmedAt);
      feedback.success('Penerimaan berhasil dikonfirmasi');
      router.refresh();
    });
  }
  return <section aria-label="Konfirmasi penerimaan" className="rounded-card border border-line bg-card p-5">
    {confirmed ? <div className="flex items-start gap-3">
      <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-ok" aria-hidden />
      <div><p className="font-semibold">Penerimaan sudah dikonfirmasi</p>
        <p className="mt-1 text-[13px] text-ink-muted">{new Date(confirmed).toLocaleString('id-ID', {
          timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
        })}</p></div>
    </div> : <div className="flex flex-wrap items-center justify-between gap-4">
      <div className="min-w-0 flex-1 basis-64"><h2 className="font-bold">Periksa dan konfirmasi penerimaan</h2>
        <p className="mt-1 text-[14px] text-ink-muted">Penerimaan {receivedSummary || '0'} sudah disimpan. Pastikan jumlahnya benar sebelum dikonfirmasi.</p>
        <p className="mt-1 text-[13px] text-ink-muted">Setelah dikonfirmasi, data diteruskan ke SAP dan tidak bisa dibatalkan.</p>
      </div>
      {canConfirm ? <button type="button" onClick={confirm} disabled={pending}
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-accent px-5 text-[14px] font-semibold text-white transition-colors hover:bg-accent-soft disabled:cursor-wait disabled:opacity-50">
        {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <CheckCircle2 className="size-4" aria-hidden />}
        {pending ? 'Mengonfirmasi…' : 'Konfirmasi penerimaan'}
      </button> : <p className="text-[13px] text-ink-muted">Menunggu konfirmasi petugas yang berwenang.</p>}
    </div>}
    {error ? <p role="alert" className="mt-3 text-[14px] text-ng">{error}</p> : null}
  </section>;
}
