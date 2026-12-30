'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export type PageMeta = { page: number; perPage: number; total: number; totalPages: number };

/** Halaman baru dibaca dari baris pertama; layar hanya digeser bila awal tabel sudah tidak terlihat. */
function toTop(link: HTMLElement) {
  const card = link.closest('nav')?.parentElement;
  const table = card?.querySelector('table')?.parentElement;
  table?.scrollTo({ top: 0 });
  // Di HP tabel bisa diganti kartu (disembunyikan), jadi patokannya wadah luar.
  const box = table?.offsetParent ? table : card;
  if (box && box.getBoundingClientRect().top < 0) box.scrollIntoView({ block: 'start' });
}

/**
 * Kaki tabel: jumlah baris dan pindah halaman. Filter lain di alamat dipertahankan.
 * `param` diganti bila satu halaman punya dua tabel.
 */
export function Pagination({ meta, param = 'page' }: { meta: PageMeta; param?: string }) {
  const path = usePathname();
  const current = useSearchParams();
  if (meta.total === 0) return null;
  const first = (meta.page - 1) * meta.perPage + 1;
  const number = (value: number) => value.toLocaleString('id-ID');

  function link(page: number, label: string, icon: React.ReactNode, disabled: boolean) {
    const className = 'inline-flex h-10 items-center gap-1.5 rounded-full border border-line bg-card px-4 font-medium transition-colors duration-200 hover:border-line-strong hover:bg-surface';
    const content = page < meta.page ? <>{icon}{label}</> : <>{label}{icon}</>;
    if (disabled) return <span aria-disabled className={`${className} pointer-events-none opacity-45`}>{content}</span>;
    const params = new URLSearchParams(current);
    params.set(param, String(page));
    return <Link href={`${path}?${params}`} scroll={false} prefetch={false} className={className}
      onClick={(event) => toTop(event.currentTarget)}>{content}</Link>;
  }

  return (
    <nav aria-label="Halaman tabel" className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-6 py-4 text-[14px] first:border-t-0">
      <p className="tabular text-ink-muted">
        {first <= meta.total ? `${number(first)}–${number(Math.min(first + meta.perPage - 1, meta.total))} dari ${number(meta.total)}` : `${number(meta.total)} data`}
        {meta.totalPages > 1 ? ` · Halaman ${number(meta.page)} dari ${number(meta.totalPages)}` : ''}
      </p>
      {meta.totalPages > 1 ? (
        <div className="flex gap-2">
          {link(Math.min(meta.page - 1, meta.totalPages), 'Sebelumnya', <ChevronLeft className="size-4" strokeWidth={2} aria-hidden />, meta.page <= 1)}
          {link(meta.page + 1, 'Berikutnya', <ChevronRight className="size-4" strokeWidth={2} aria-hidden />, meta.page >= meta.totalPages)}
        </div>
      ) : null}
    </nav>
  );
}
