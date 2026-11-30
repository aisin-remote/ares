'use client';

import { useEffect, useId, useRef } from 'react';
import { X } from 'lucide-react';

export function KanbanPreviewModal({ url, loading, partNo, onClose }: {
  url: string | null;
  loading: boolean;
  partNo: string;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const panel = dialog.current!;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.showModal();
    return () => {
      panel.close();
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  return <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={descriptionId}
    onCancel={(event) => { event.preventDefault(); onClose(); }}
    onClick={(event) => {
      if (event.target !== event.currentTarget) return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
    }}
    className="fixed inset-0 m-auto h-[min(88dvh,850px)] max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-[1280px] overflow-hidden rounded-card border border-line bg-shell p-0 text-ink shadow-shell backdrop:bg-black/50 backdrop:backdrop-blur-[2px]">
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-start gap-4 border-b border-line p-5 sm:px-6">
        <div className="min-w-0 flex-1">
          <h2 id={titleId} className="text-lg font-bold">Preview kanban · {partNo}</h2>
          <p id={descriptionId} className="mt-1 text-sm text-ink-muted">Mengikuti isian saat ini, belum disimpan. Nomor order, jadwal, dan serial terisi setelah order diterbitkan; QR preview hanya contoh.</p>
        </div>
        <button type="button" autoFocus onClick={onClose} aria-label="Tutup preview"
          className="grid size-11 shrink-0 place-items-center rounded-full border border-line transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-accent"><X aria-hidden className="size-5" /></button>
      </header>
      <div className="min-h-0 flex-1 bg-surface p-3 sm:p-5">
        {loading ? <p role="status" className="grid h-full place-items-center text-sm text-ink-muted">Menyiapkan preview kanban…</p>
          : url && <iframe title={`Preview kanban ${partNo}`} src={`${url}#toolbar=0&navpanes=0&view=Fit&page=1`} className="h-full w-full rounded-xl border border-line bg-white" />}
      </div>
    </div>
  </dialog>;
}
