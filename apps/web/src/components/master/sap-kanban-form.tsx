'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Eye } from 'lucide-react';
import type { SapKanbanMasterRow, SaveSapKanbanInput } from '@ares/contracts';
import { saveSapKanbanAction } from '@/app/(app)/master/kanban/actions';
import { useFeedback } from '@/components/ui/feedback-provider';
import { KanbanPreviewModal } from './kanban-preview-modal';

export function SapKanbanForm({ row, backHref }: { row: SapKanbanMasterRow; backHref: string }) {
  const qtyId = useId();
  const backNoId = useId();
  const rackId = useId();
  const boxId = useId();
  const errorId = useId();
  const [value, setValue] = useState(String(row.qty ?? ''));
  const [backNo, setBackNo] = useState(row.backNo ?? '');
  const [rack, setRack] = useState(row.rack ?? '');
  const [boxType, setBoxType] = useState(row.boxType ?? '');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const previewAbort = useRef<AbortController | null>(null);
  const busy = pending || previewBusy;
  const router = useRouter();
  const feedback = useFeedback();

  useEffect(() => () => previewAbort.current?.abort(), []);
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);

  function draft(): SaveSapKanbanInput | null {
    const qty = Number(value);
    if (!value.trim() || !Number.isInteger(qty) || qty < 1 || qty > 2_147_483_647) {
      setError('Isi qty per kanban dengan angka bulat minimal 1.');
      return null;
    }
    if (!backNo.trim() || backNo.trim().length > 6) {
      setError('Isi back number maksimal 6 karakter.');
      return null;
    }
    setError(null);
    return { kanbanId: row.kanbanId, supplierId: row.supplierId, material: row.material,
      expectedQty: row.qty, expectedBackNo: row.backNo, qty, backNo: backNo.trim(),
      rack: rack.trim() || null, boxType: boxType.trim() || null, expectedRack: row.rack, expectedBoxType: row.boxType };
  }

  function save() {
    if (busy) return;
    const input = draft();
    if (!input) return;
    startTransition(async () => {
      const result = await saveSapKanbanAction(input);
      if ('error' in result) { setError(result.error); return; }
      feedback.success('Master kanban tersimpan', `${row.partNo}: ${result.qty.toLocaleString('id-ID')} ${row.uom ?? ''} per kanban.${result.localUpdated ? '' : ' Lengkapi pengaturan Part Supplier untuk menggunakan data ini di order ARES.'}`);
      router.push(backHref);
      router.refresh();
    });
  }

  function closePreview() {
    previewAbort.current?.abort();
    previewAbort.current = null;
    setPreviewBusy(false);
    setPreviewUrl(null);
  }

  async function preview() {
    if (busy) return;
    const input = draft();
    if (!input) return;
    setPreviewUrl(null);
    setPreviewBusy(true);
    const controller = new AbortController();
    previewAbort.current = controller;
    try {
      const response = await fetch('/api/master/kanban/preview', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input), signal: controller.signal,
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null) as { message?: string } | null;
        setError(result?.message ?? 'Preview belum dapat ditampilkan. Coba kembali.');
        return;
      }
      const blob = await response.blob();
      if (!controller.signal.aborted) setPreviewUrl(URL.createObjectURL(blob));
    } catch {
      if (!controller.signal.aborted) setError('Koneksi terputus. Coba buka preview kembali.');
    } finally {
      if (previewAbort.current === controller) setPreviewBusy(false);
    }
  }

  return <form onSubmit={(event) => { event.preventDefault(); save(); }}>
    <div className="grid gap-8 p-6 lg:grid-cols-2 lg:gap-12">
      <section aria-label="Data kanban dari staging">
        <h3 className="mb-5 font-semibold">Informasi supplier dan part</h3>
        <dl className="space-y-5 text-sm">
          <div><dt className="text-ink-muted">Supplier</dt><dd className="mt-1 font-semibold">{row.supplierName ?? row.supplierId}</dd><dd className="text-ink-muted">{row.supplierId}</dd></div>
          <div><dt className="text-ink-muted">Part</dt><dd className="mt-1 font-semibold">{row.partNo}</dd><dd className="text-ink-muted">{row.partName ?? '—'}</dd></div>
          <div className="grid grid-cols-2 gap-5">
            <div><dt className="text-ink-muted">Back no</dt><dd className="mt-1">{row.backNo ?? 'Belum tersedia'}</dd></div>
            <div><dt className="text-ink-muted">Plant</dt><dd className="mt-1">{row.plant ?? '—'}</dd></div>
            <div className="col-span-2"><dt className="text-ink-muted">Lokasi</dt><dd className="mt-1 break-words">{row.slocTo ?? row.locations ?? '—'}</dd></div>
            <div><dt className="text-ink-muted">Kemasan</dt><dd className="mt-1">{row.boxType ?? '—'}</dd></div>
            <div><dt className="text-ink-muted">Rak</dt><dd className="mt-1">{row.rack ?? '—'}</dd></div>
          </div>
        </dl>
      </section>
      <section aria-label="Pengisian master kanban" className="space-y-6 border-t border-line pt-6 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
        <h3 className="font-semibold">Qty, back number, dan lokasi</h3>
        <div>
          <label htmlFor={backNoId} className="block text-sm font-semibold">Back number <span className="text-ng">*</span></label>
          <input id={backNoId} type="text" required maxLength={6} autoFocus value={backNo} disabled={busy}
            onChange={(event) => { setBackNo(event.target.value); setPreviewUrl(null); }} aria-describedby={`${backNoId}-hint`}
            className="mt-2 h-12 w-full rounded-input border border-line bg-field px-4 font-semibold focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50" />
          <p id={`${backNoId}-hint`} className="mt-2 text-sm text-ink-muted">Isi maksimal 6 karakter. Back number dapat diubah kembali setelah disimpan.</p>
        </div>
        <div>
          <label htmlFor={qtyId} className="block text-sm font-semibold">Jumlah per kanban <span className="text-ng">*</span></label>
          <div className="relative mt-2">
            <input id={qtyId} type="number" inputMode="numeric" required step={1} min={1} max={2_147_483_647}
              value={value} readOnly={!!row.partQty} disabled={busy} onChange={(event) => { setValue(event.target.value); setPreviewUrl(null); }}
              aria-describedby={error ? errorId : undefined}
              className="h-12 w-full rounded-input border border-line bg-field pl-4 pr-16 text-lg font-semibold focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50" />
            <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-sm text-ink-muted">{row.uom ?? ''}</span>
          </div>
          <p className="mt-2 text-sm text-ink-muted">{row.partQty ? 'Jumlah mengikuti master Part SAP. Perubahan qty dilakukan di SAP.' : 'Isi jumlah satuan part dalam satu kanban, dengan angka bulat minimal 1.'}</p>
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <div><label htmlFor={rackId} className="block text-sm font-semibold">Rak</label>
            <input id={rackId} value={rack} maxLength={15} disabled={busy} onChange={e => { setRack(e.target.value); setPreviewUrl(null); }}
              className="mt-2 h-12 w-full rounded-input border border-line bg-field px-4 focus-visible:outline-2 focus-visible:outline-accent" />
            <p className="mt-2 text-xs text-ink-muted">Maksimal 15 karakter, per supplier dan kanban.</p></div>
          <div><label htmlFor={boxId} className="block text-sm font-semibold">Kemasan / tipe box</label>
            <input id={boxId} value={boxType} maxLength={4} disabled={busy} onChange={e => { setBoxType(e.target.value); setPreviewUrl(null); }}
              className="mt-2 h-12 w-full rounded-input border border-line bg-field px-4 focus-visible:outline-2 focus-visible:outline-accent" />
            <p className="mt-2 text-xs text-ink-muted">Maksimal 4 karakter. Kosong memakai kemasan master part bila tersedia.</p></div>
        </div>
        {error && <p id={errorId} role="alert" className="text-sm text-ng">{error}</p>}
      </section>
    </div>
    <footer className="flex flex-wrap justify-end gap-3 border-t border-line px-6 py-4">
      <button type="button" onClick={() => router.push(backHref)} disabled={busy} className="h-11 rounded-full px-5 text-sm font-semibold hover:bg-surface focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50">Batal</button>
      <button type="button" onClick={() => void preview()} disabled={busy} className="inline-flex h-11 items-center gap-2 rounded-full border border-line px-5 text-sm font-semibold hover:bg-surface focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"><Eye aria-hidden className="size-4" />{previewBusy ? 'Membuka preview…' : 'Preview Kanban'}</button>
      <button type="submit" disabled={busy} className="inline-flex h-11 items-center gap-2 rounded-full bg-accent px-6 text-sm font-semibold text-white hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"><Check aria-hidden className="size-4" />{pending ? 'Menyimpan…' : 'Simpan'}</button>
    </footer>
    {(previewBusy || previewUrl) && <KanbanPreviewModal url={previewUrl} loading={previewBusy} partNo={row.partNo} onClose={closePreview} />}
  </form>;
}
