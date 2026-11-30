'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { PoSyncResult, PoSyncStatus } from '@ares/contracts';
import { poJobAction, setPoPullDayAction, syncPoAction } from '@/app/(app)/po/actions';
import { Card } from '../ui/card';
import { Table, Th, Td, Tr } from '../ui/table';
import { ChevronDown, Download, Eye, RefreshCw } from 'lucide-react';

export function PoSync({ status, canSync, canSchedule, supplierFilter }: {
  status: PoSyncStatus; canSync: boolean; canSchedule: boolean; supplierFilter: string;
}) {
  const [pullDay, setPullDay] = useState(String(status.pullDay));
  const [savingDay, setSavingDay] = useState(false);
  const [dayMessage, setDayMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [mode, setMode] = useState<'preview' | 'import' | null>(null);
  const [jobId, setJobId] = useState<string>();
  const [message, setMessage] = useState('');
  const [result, setResult] = useState<PoSyncResult | null>(null);
  const [navigating, startNavigation] = useTransition();
  const router = useRouter();
  const busy = mode !== null;
  const locked = busy || savingDay || navigating;
  const monthLabel = new Date(`${status.month}-01T00:00:00+07:00`).toLocaleDateString('id-ID', {
    timeZone: 'Asia/Jakarta', month: 'long', year: 'numeric',
  });

  useEffect(() => {
    if (!jobId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const job = await poJobAction(jobId);
        if (cancelled) return;
        if (!('state' in job) || job.state === 'failed') {
          setMessage(job.error || 'Penarikan PO gagal. Silakan coba lagi.');
          setMode(null); setJobId(undefined); return;
        }
        if (job.state === 'completed') {
          setResult(job.result); setMode(null); setJobId(undefined); router.refresh(); return;
        }
        timer = setTimeout(() => void poll(), 2000);
      } catch {
        if (!cancelled) {
          setMessage('Koneksi terputus. Muat ulang halaman untuk memeriksa hasil.');
          setMode(null); setJobId(undefined);
        }
      }
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [jobId, router]);

  function changeMonth(month: string) {
    if (locked || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return;
    const query = new URLSearchParams({ month });
    if (supplierFilter !== 'ALL') query.set('status', supplierFilter);
    startNavigation(() => router.push(`/po?${query}`));
  }

  async function start(preview: boolean) {
    if (locked) return;
    setMode(preview ? 'preview' : 'import'); setMessage(''); setResult(null);
    try {
      const response = await syncPoAction(status.month, preview);
      if ('error' in response || !response.jobId) {
        setMessage('error' in response ? response.error : 'Proses belum berhasil masuk antrean.');
        setMode(null); return;
      }
      setJobId(response.jobId);
    } catch {
      setMessage('Koneksi terputus. Muat ulang halaman untuk memeriksa hasil.'); setMode(null);
    }
  }

  async function saveDay(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (locked) return;
    const day = Number(pullDay);
    if (!Number.isInteger(day) || day < 1 || day > 28) {
      setDayMessage({ text: 'Isi tanggal 1 sampai 28.', error: true }); return;
    }
    setSavingDay(true); setDayMessage(null);
    try {
      const response = await setPoPullDayAction(day);
      setDayMessage('error' in response ? { text: response.error, error: true }
        : { text: `Jadwal disimpan: setiap tanggal ${response.pullDay}.`, error: false });
    } catch {
      setDayMessage({ text: 'Jadwal belum tersimpan. Periksa koneksi lalu coba lagi.', error: true });
    } finally {
      setSavingDay(false);
    }
  }

  const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-full border border-line px-5 text-sm font-semibold transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50';

  return <Card className="mb-5">
    <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <label className="grid gap-1.5 text-sm font-semibold">Bulan berlaku PO
          <input type="month" defaultValue={status.month} onInput={(event) => changeMonth(event.currentTarget.value)} disabled={locked}
            className="h-11 w-full min-w-48 rounded-input border border-line-strong bg-field px-3 text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50" />
        </label>
        <p className="max-w-72 text-sm text-ink-soft" role={navigating ? 'status' : undefined}>
          {navigating ? 'Menampilkan PO…' : status.syncedAt
            ? `Terakhir ditarik ${new Date(status.syncedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
            : 'Belum ada PO yang ditarik pada bulan ini.'}
        </p>
      </div>
      {canSync && <button type="button" className={`${button} shrink-0 border-transparent bg-accent text-white hover:bg-accent-soft`}
        disabled={locked || !status.enabled} onClick={() => void start(false)}>
        {mode === 'import' ? <RefreshCw aria-hidden className="size-4 animate-spin" /> : <Download aria-hidden className="size-4" />}
        {mode === 'import' ? 'Menarik PO…' : 'Tarik PO dari SAP'}
      </button>}
    </div>

    {canSync && !status.enabled && <p className="px-5 pb-4 text-sm text-warn sm:px-6">Tarik PO belum diaktifkan. Hubungi Admin; pratinjau tetap tersedia di Opsi lainnya.</p>}
    {busy && <p role="status" className="flex items-center gap-2 px-5 pb-4 text-sm text-ink-soft sm:px-6"><RefreshCw aria-hidden className="size-4 animate-spin" />{mode === 'preview' ? 'Menyiapkan pratinjau PO…' : `Menarik PO untuk ${monthLabel}…`}</p>}
    {message && <p role="alert" className="px-5 pb-4 text-sm text-ng sm:px-6">{message}</p>}

    {result && <div className="mx-5 mb-5 space-y-3 rounded-2xl border border-line bg-surface p-4 sm:mx-6" aria-live="polite">
      <p className="text-sm font-semibold">{result.preview ? 'Pratinjau PO' : 'Penarikan PO selesai'} · {monthLabel}</p>
      <p className="text-sm text-ink-soft">{result.imported.toLocaleString('id-ID')} item {result.preview ? 'siap ditarik' : 'tersimpan'}{result.failed > 0 ? ` · ${result.failed.toLocaleString('id-ID')} item perlu diperiksa` : ''}</p>
      {result.fetched === 0 && <p className="text-sm text-ink-soft">Belum ada PO SAP untuk bulan ini.</p>}
      {result.preview && result.imported > 0 && <p className="text-sm text-ink-soft">Data belum disimpan. Gunakan Tarik PO dari SAP untuk memperbarui daftar.</p>}
      {result.issues.length > 0 && <details>
        <summary className="cursor-pointer py-2 text-sm font-semibold text-warn focus-visible:outline-2 focus-visible:outline-accent">Lihat {result.failed} item yang perlu diperiksa</summary>
        <ul className="mt-2 max-h-60 space-y-2 overflow-y-auto text-sm text-ink-soft">{result.issues.map((issue, index) => <li key={`${issue.poNo}-${index}`}>PO {issue.poNo}: {issue.reason}</li>)}</ul>
      </details>}
      {result.rows.length > 0 && <details>
        <summary className="cursor-pointer py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-accent">Lihat rincian {result.rows.length} item PO</summary>
        <div className="mt-2 max-h-80 overflow-auto"><Table><thead><tr><Th>PO / item</Th><Th>Supplier SAP</Th><Th>Material</Th><Th>Qty PO</Th></tr></thead>
          <tbody>{result.rows.map((row) => <Tr key={`${row.poNo}-${row.item}`}><Td>{row.poNo} / {row.item}</Td><Td>{row.vendorNo}</Td><Td>{row.material}</Td><Td>{row.orderedQty.toLocaleString('id-ID')}</Td></Tr>)}</tbody>
        </Table></div>
      </details>}
    </div>}

    {(canSync || canSchedule) && <details className="group border-t border-line">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-5 py-3 text-sm font-semibold text-ink-soft focus-visible:outline-2 focus-visible:outline-accent sm:px-6 [&::-webkit-details-marker]:hidden">
        <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" />Opsi lainnya
      </summary>
      <div className="space-y-5 border-t border-line px-5 py-5 sm:px-6">
        {canSync && <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div><h2 className="text-sm font-semibold">Periksa PO sebelum ditarik</h2><p className="mt-1 text-sm text-ink-soft">Lihat data SAP untuk {monthLabel} tanpa menyimpannya.</p></div>
          <button type="button" className={`${button} shrink-0`} disabled={locked} onClick={() => void start(true)}><Eye aria-hidden className="size-4" />Pratinjau PO</button>
        </div>}
        <div className={canSync ? 'border-t border-line pt-5' : undefined}>
          <h2 className="text-sm font-semibold">Jadwal penarikan otomatis</h2>
          <p className="mt-1 text-sm text-ink-soft">{status.enabled ? `Aktif setiap tanggal ${status.pullDay} untuk PO bulan berikutnya.` : 'Belum aktif. Hubungi Admin untuk mengaktifkan penarikan otomatis.'}</p>
          {canSchedule && <form onSubmit={(event) => void saveDay(event)} className="mt-3 flex flex-wrap items-end gap-3">
            <label className="grid gap-1.5 text-sm font-semibold">Tanggal setiap bulan
              <input type="number" inputMode="numeric" min={1} max={28} step={1} required value={pullDay} onChange={(event) => { setPullDay(event.target.value); setDayMessage(null); }} disabled={locked}
                className="h-11 w-28 rounded-input border border-line-strong bg-field px-3 text-ink focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50" />
            </label>
            <button type="submit" className={button} disabled={locked || !pullDay || Number(pullDay) === status.pullDay}>{savingDay ? 'Menyimpan…' : 'Simpan jadwal'}</button>
          </form>}
          {dayMessage && <p role={dayMessage.error ? 'alert' : 'status'} className={`mt-3 text-sm ${dayMessage.error ? 'text-ng' : 'text-ink-soft'}`}>{dayMessage.text}</p>}
        </div>
        <p className="border-t border-line pt-4 text-xs leading-5 text-ink-soft">Bulan berlaku mengikuti jadwal kirim order. PO yang dibuat SAP bulan sebelumnya dipakai untuk bulan yang dipilih.</p>
      </div>
    </details>}
  </Card>;
}
