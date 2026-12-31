'use client';

import { useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { CalendarDays, ChevronLeft, ChevronRight, FileUp, List, Plus } from 'lucide-react';
import type { EntityDef } from '@ares/contracts';
import { Button } from '../ui/button';
import { Card, CardDivider, CardHeader } from '../ui/card';
import { cn } from '../ui/cn';
import { IconButton } from '../ui/icon-button';
import { HolidayPdfImport } from './holiday-pdf-import';
import { MasterForm } from './master-form';

type Holiday = { id: number; date: string; name: string; isActive: boolean };

const WEEKDAYS = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];
const monthName = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', month: 'long' });
const longDate = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

/**
 * Kartu tunggal Kalender Libur (F-05): kalender setahun atau daftar, tambah, dan upload PDF.
 * Tabel dan pencarian datang dari server; pilihan tampilan disimpan di alamat supaya
 * bertahan saat pindah halaman daftar atau halaman dimuat ulang.
 */
export function HolidayCalendar({ def, saved, today, table, search }: {
  def: EntityDef; saved: Holiday[]; today: string; table: React.ReactNode; search: React.ReactNode;
}) {
  const isList = useSearchParams().get('view') === 'list';
  const [file, setFile] = useState<File | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  // Buka di tahun libur terdekat, supaya akhir tahun langsung menampilkan kalender tahun depan.
  const [year, setYear] = useState(() => Number((saved.find((row) => row.date >= today)?.date ?? today).slice(0, 4)));
  const [form, setForm] = useState<{ key: number; open: boolean; date: string; row: Holiday | null }>({ key: 0, open: false, date: '', row: null });
  const byDate = new Map(saved.map((row) => [row.date, row]));
  const inYear = saved.filter((row) => row.date.startsWith(`${year}-`));
  const active = inYear.filter((row) => row.isActive);

  const openForm = (date: string, row: Holiday | null) => setForm({ key: form.key + 1, open: true, date, row });

  function show(list: boolean) {
    const params = new URLSearchParams(window.location.search);
    if (list) params.set('view', 'list');
    else params.delete('view');
    window.history.replaceState(null, '', `${window.location.pathname}${params.size ? `?${params}` : ''}`);
  }

  // Selama hasil PDF diperiksa, tombol lain disembunyikan supaya koreksinya tidak hilang karena pindah tampilan.
  if (file) return (
    <Card>
      <CardHeader icon={FileUp} title="Periksa hasil upload" subtitle={file.name} />
      <CardDivider />
      <HolidayPdfImport file={file} saved={saved} onClose={() => setFile(null)}
        onSaved={(savedYear) => { setYear(savedYear); setFile(null); }} />
    </Card>
  );

  return (
    <>
      <Card>
        <CardHeader icon={CalendarDays} title="Hari libur"
          subtitle={<span aria-live="polite">{isList ? 'Semua tahun, urut tanggal'
            : `${active.length ? `${active.length} hari libur` : 'Belum ada hari libur'} di ${year} · klik tanggal untuk menambah atau mengubah`}</span>}
          search={isList ? search : undefined} />
        <div className="flex flex-wrap items-center justify-between gap-3 px-6 pb-5">
          <div className="flex flex-wrap items-center gap-3">
            <div role="group" aria-label="Pilih tampilan" className="flex rounded-2xl bg-surface p-1">
              {([['Kalender', CalendarDays, false], ['Daftar', List, true]] as const).map(([label, Icon, list]) => (
                <button key={label} type="button" aria-pressed={isList === list} onClick={() => show(list)}
                  className={cn('flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold', isList === list ? 'bg-card text-ink shadow-sm' : 'text-ink-soft hover:text-ink')}>
                  <Icon className="size-4" strokeWidth={2} aria-hidden />{label}
                </button>
              ))}
            </div>
            {isList ? null : (
              <div className="flex items-center gap-1.5">
                <IconButton icon={ChevronLeft} size="sm" label={`Lihat ${year - 1}`} onClick={() => setYear(year - 1)} />
                <span className="w-12 text-center text-[15px] font-bold tabular-nums">{year}</span>
                <IconButton icon={ChevronRight} size="sm" label={`Lihat ${year + 1}`} onClick={() => setYear(year + 1)} />
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <input ref={picker} type="file" accept=".pdf,.jpg,.jpeg,.png" aria-label="File kalender kerja" tabIndex={-1} className="sr-only"
              onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
            <Button variant="outline" icon={FileUp} onClick={() => picker.current?.click()}>Upload PDF</Button>
            <Button icon={Plus} onClick={() => openForm('', null)}>Tambah {def.singular}</Button>
          </div>
        </div>
        <CardDivider />
        {isList ? table : <>
        <div className="grid gap-x-9 gap-y-7 px-6 py-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 12 }, (_, month) => {
            const prefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
            const count = active.filter((row) => row.date.startsWith(prefix)).length;
            const lead = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7;
            const length = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
            return (
              <section key={month} aria-label={`${monthName.format(Date.UTC(year, month))} ${year}`}>
                <h3 className="mb-2 flex items-baseline justify-between px-1 text-[15px] font-bold">
                  {monthName.format(Date.UTC(year, month))}
                  {count ? <span className="text-xs font-semibold text-ng">{count} libur</span> : null}
                </h3>
                <div className="grid grid-cols-7 gap-0.5 text-center">
                  {WEEKDAYS.map((name) => <span key={name} aria-hidden className="py-1 text-[11px] font-semibold text-ink-muted">{name}</span>)}
                  {Array.from({ length }, (_, index) => {
                    const date = prefix + String(index + 1).padStart(2, '0');
                    const row = byDate.get(date) ?? null;
                    const column = (lead + index) % 7;
                    const label = row ? `${row.name}${row.isActive ? '' : ' (nonaktif)'}` : null;
                    return (
                      <button key={date} type="button"
                        // Hanya hari libur yang ikut urutan Tab; menambah lewat keyboard memakai tombol Tambah.
                        tabIndex={row ? undefined : -1}
                        style={index ? undefined : { gridColumnStart: lead + 1 }}
                        aria-label={`${longDate.format(Date.parse(date))}${label ? `, ${label}` : ''}`}
                        aria-current={date === today ? 'date' : undefined}
                        onClick={() => openForm(date, row)}
                        className={cn(
                          'group/hari relative grid aspect-square place-items-center rounded-lg text-[13px] tabular-nums outline-none transition-colors duration-150',
                          'focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-card',
                          row?.isActive ? 'bg-ng font-bold text-card'
                            : row ? 'border border-dashed border-ng text-ink-muted hover:bg-surface'
                              : column > 4 ? 'text-ink-muted hover:bg-surface' : 'font-medium text-ink hover:bg-surface',
                          date === today && 'underline decoration-2 underline-offset-4',
                        )}>
                        {index + 1}
                        {label ? (
                          <span aria-hidden className={cn('a-fade pointer-events-none absolute bottom-full z-20 hidden w-max max-w-48 pb-1.5 text-left group-hover/hari:block group-focus-visible/hari:block',
                            column > 2 ? 'right-0' : 'left-0')}>
                            <span className="block rounded-xl bg-ink px-3 py-2 text-[13px] font-semibold leading-snug text-card shadow-lift">{label}</span>
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
        <CardDivider />
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-6 py-4 text-[13px] text-ink-soft">
          <span className="flex items-center gap-2"><span aria-hidden className="size-4 rounded bg-ng" />Libur</span>
          <span className="flex items-center gap-2"><span aria-hidden className="size-4 rounded border border-dashed border-ng" />Nonaktif, tidak dihitung libur</span>
        </div>
        </>}
      </Card>
      <MasterForm key={form.key} entity="holidays" row={form.row} options={{}} open={form.open} onClose={() => setForm({ ...form, open: false })}
        def={{ ...def, fields: def.fields.map((field) => (field.name === 'date' ? { ...field, defaultValue: form.date } : field)) }} />
    </>
  );
}
