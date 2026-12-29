'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, CheckCircle2, Loader2, Send } from 'lucide-react';
import type { SapVbResult, SapVbStatus } from '@ares/contracts';
import { runVbAction, vbJobAction } from '@/app/(app)/sap/actions';
import { Card, CardHeader } from '../ui/card';

const DISCONNECTED = 'Koneksi terputus. Muat ulang halaman dan cek daftarnya sebelum mengirim lagi.';

/** ponytail: tombol sementara untuk program VB, lihat SapVbService. */
export function VbRunner({ pending, error }: Pick<SapVbStatus, 'pending' | 'error'>) {
  const [jobId, setJobId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [results, setResults] = useState<SapVbResult[]>([]);
  const router = useRouter();

  useEffect(() => {
    if (!jobId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (text = '') => { setMessage(text); setBusy(false); setJobId(undefined); router.refresh(); };
    const poll = async () => {
      try {
        const job = await vbJobAction(jobId);
        if (cancelled) return;
        if (!('state' in job) || job.state === 'failed') return finish(job.error || 'Pengiriman gagal. Cek daftarnya lagi.');
        if (job.state === 'completed') { setResults(job.result ?? []); return finish(); }
        timer = setTimeout(() => void poll(), 2000);
      } catch {
        if (!cancelled) finish(DISCONNECTED);
      }
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [jobId, router]);

  async function send() {
    setBusy(true); setMessage(''); setResults([]);
    try {
      const response = await runVbAction(pending.map(({ pds, seq }) => ({ pds, seq })));
      if (!('error' in response) && response.jobId) { setJobId(response.jobId); return; }
      setMessage('error' in response ? response.error : 'Pengiriman belum dimulai. Coba lagi.');
    } catch {
      setMessage(DISCONNECTED);
    }
    setBusy(false);
  }

  return (
    <Card className="mb-5">
      <CardHeader icon={Send} title="Kirim penerimaan ke SAP"
        subtitle={error ? 'Daftar belum bisa dibaca' : pending.length ? `${pending.length} penerimaan menunggu dikirim` : 'Semua penerimaan sudah dikirim'} />
      <div className="space-y-4 p-5">
        {error ? <p role="alert" className="text-[14px] text-ng">{error}</p> : null}
        {pending.length > 0 ? (
          <>
            <ul className="divide-y divide-line text-[14px]">
              {pending.map((row) => (
                <li key={`${row.pds}-${row.seq}`} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                  <span><strong className="tabular">{row.pds}</strong> <span className="text-ink-muted">{row.supplier}</span></span>
                  <span className="tabular text-ink-muted">{row.parts} part · {row.qty.toLocaleString('id-ID')} pcs</span>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => void send()} disabled={busy}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-accent px-5 text-[14px] font-semibold text-white transition-colors hover:bg-accent-soft disabled:cursor-wait disabled:opacity-50">
                {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Send className="size-4" aria-hidden />}
                {busy ? 'Mengirim…' : `Kirim ${pending.length} penerimaan`}
              </button>
              <p className="text-[13px] text-ink-muted">Pastikan jumlahnya benar. Yang sudah masuk SAP tidak bisa dibatalkan dari ARES.</p>
            </div>
          </>
        ) : null}
        {message ? <p role="alert" className="text-[14px] text-ng">{message}</p> : null}
        {results.length > 0 ? (
          <ul aria-live="polite" className="space-y-1.5 text-[14px]">
            {results.map((row) => (
              <li key={row.pds} className={`flex items-start gap-2 ${row.error ? 'text-ng' : 'text-ok'}`}>
                {row.error ? <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden /> : <CheckCircle2 className="mt-0.5 size-4 shrink-0" aria-hidden />}
                <span><strong className="tabular">{row.pds}</strong>: {row.error ?? `berhasil, nomor SAP ${row.sapDocNumber}`}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </Card>
  );
}
