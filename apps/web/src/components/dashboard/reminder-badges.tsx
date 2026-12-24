'use client';

import { useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { ChevronRight, X } from 'lucide-react';
import type { getDashboardSummary } from '@/lib/queries';
import { jam, tanggal } from '@/components/picklist/status';
import { cn } from '@/components/ui/cn';

type Supplier = Awaited<ReturnType<typeof getDashboardSummary>>['supplierTertinggal'][number];
const categories = {
  pendingDownload: { label: 'belum diunduh', tone: 'bg-warn text-black', count: 'belumUnduh' },
  pendingConfirmation: { label: 'belum dikonfirmasi', tone: 'bg-live text-card', count: 'belumKonfirmasi' },
} as const;
type Category = keyof typeof categories;

export function ReminderBadges({ supplier }: { supplier: Supplier }) {
  const [selected, select] = useState<Category | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const orders = selected ? supplier.orders.filter(order => order[selected]) : [];

  useEffect(() => {
    if (!selected || !dialog.current) return;
    const panel = dialog.current;
    const previous = document.body.style.overflow;
    panel.showModal();
    document.body.style.overflow = 'hidden';
    return () => {
      panel.close();
      document.body.style.overflow = previous;
    };
  }, [selected]);

  return <div className="flex flex-wrap gap-2 text-xs tabular-nums">
    {(Object.keys(categories) as Category[]).map(key => {
      const { label, tone, count } = categories[key];
      return supplier[count] > 0 && <button key={key} type="button" aria-haspopup="dialog"
        aria-label={supplier.vendorName + ', ' + supplier[count] + ' Order Sheet ' + label}
        onClick={() => select(key)}
        className={cn('inline-flex items-center gap-1 rounded-full py-1.5 pl-3 pr-2 font-medium hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink', tone)}>
        <strong>{supplier[count]}</strong> {label}<ChevronRight size={14} aria-hidden />
      </button>;
    })}
    {selected && <dialog ref={dialog} aria-labelledby={title}
      onCancel={e => { e.preventDefault(); select(null); }}
      onClick={e => { if (e.target === e.currentTarget) select(null); }}
      className="fixed inset-0 m-auto w-[calc(100vw-2rem)] max-w-lg rounded-card border border-line bg-card p-0 text-ink shadow-shell backdrop:bg-black/50 backdrop:backdrop-blur-sm">
      <div className="flex max-h-[80dvh] flex-col">
        <header className="flex items-start justify-between gap-3 px-5 pt-5 pb-4">
          <div>
            <h3 id={title} className="text-lg font-bold">{orders.length} Order Sheet {categories[selected].label}</h3>
            <p className="mt-1 text-sm text-ink-soft">{supplier.vendorName}</p>
          </div>
          <button type="button" aria-label="Tutup" onClick={() => select(null)}
            className="grid size-10 shrink-0 place-items-center rounded-full bg-surface hover:bg-line"><X size={18} /></button>
        </header>
        <ul className="scroll-slim space-y-2 overflow-y-auto px-5 pb-5">
          {orders.map(order => <li key={order.publicId}>
            <Link href={'/picklist/' + order.publicId} prefetch={false}
              className="flex items-center justify-between gap-3 rounded-2xl bg-surface px-4 py-3 hover:bg-line">
              <div>
                <strong className="text-sm">{order.number}</strong>
                <p className="mt-1 text-xs text-ink-soft">Jadwal tiba · {tanggal(order.deliveryDate)}, {jam(order.arrivalTime)} WIB</p>
              </div>
              <ChevronRight size={17} aria-hidden />
            </Link>
          </li>)}
        </ul>
      </div>
    </dialog>}
  </div>;
}
