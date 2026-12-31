'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Search } from 'lucide-react';

/**
 * Pencarian langsung saat mengetik; penyaringannya di server lewat alamat halaman.
 * Filter lain di alamat dipertahankan, nomor halaman kembali ke awal.
 */
export function LiveSearch({ placeholder, param = 'q', pageParams = ['page'], maxLength = 100, wide = false }: {
  placeholder: string;
  /** Diganti bila satu halaman punya dua tabel dengan pencarian sendiri. */
  param?: string;
  pageParams?: string[];
  maxLength?: number;
  /** Untuk contoh kata cari yang panjang. */
  wide?: boolean;
}) {
  const router = useRouter();
  const path = usePathname();
  const query = (useSearchParams().get(param) ?? '').trim();
  const [value, setValue] = useState(query);
  const [pending, startTransition] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  const requested = useRef(new Set<string>());
  const latest = useRef(query);

  useEffect(() => {
    // Respons pencarian lama tidak boleh menimpa kata yang masih diketik.
    if (requested.current.delete(query)) {
      if (query === latest.current) requested.current.clear();
    } else {
      clearTimeout(timer.current);
      setValue(query);
    }
  }, [query]);
  useEffect(() => () => clearTimeout(timer.current), []);

  function search(next: string) {
    clearTimeout(timer.current);
    const trimmed = next.trim();
    if (trimmed === query && requested.current.size === 0) return;
    requested.current.add(trimmed);
    latest.current = trimmed;
    // Alamat terkini, bukan salinan saat mengetik: filter lain bisa berubah selama menunggu.
    const params = new URLSearchParams(window.location.search);
    pageParams.forEach((name) => params.delete(name));
    if (trimmed) params.set(param, trimmed);
    else params.delete(param);
    startTransition(() => router.replace(`${path}${params.size ? `?${params}` : ''}`, { scroll: false }));
  }

  function change(next: string) {
    setValue(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => search(next), 250);
  }

  return <form onSubmit={(event) => { event.preventDefault(); search(value); }} className={`relative w-full min-w-0 ${wide ? 'sm:w-72 lg:w-96' : 'sm:w-72'}`} role="search">
    <Search className="pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2 text-ink-muted" strokeWidth={1.8} aria-hidden />
    <input ref={input} type="search" name={param} value={value} onChange={(event) => change(event.target.value)}
      placeholder={placeholder} aria-label={placeholder} maxLength={maxLength} autoComplete="off"
      className={`h-11 w-full min-w-0 rounded-full border border-line bg-card pl-11 text-[14px] text-ellipsis outline-none transition-colors duration-200 placeholder:text-ink-muted focus:border-line-strong [&::-webkit-search-cancel-button]:hidden ${value ? 'pr-16' : 'pr-4'}`} />
    {value ? <button type="button" onClick={() => { setValue(''); search(''); input.current?.focus(); }}
      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full px-2 py-1 text-[13px] font-semibold text-ink-muted hover:text-ink">Reset</button> : null}
    <span role="status" className="sr-only">{pending || value.trim() !== query ? 'Mencari…' : ''}</span>
  </form>;
}
