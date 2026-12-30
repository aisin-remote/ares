'use client';

import { useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import type { EntityDef } from '@ares/contracts';
import { Card, CardDivider, CardHeader } from '../ui/card';
import { cn } from '../ui/cn';
import { IconButton } from '../ui/icon-button';
import { HolidayPdfImport } from './holiday-pdf-import';
import { MasterForm } from './master-form';

type Holiday = { id: number; date: string; name: string; isActive: boolean };

const WEEKDAYS = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];
const monthName = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', month: 'long' });
const longDate = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });

/** Kalender Libur setahun (F-05): klik tanggal untuk menambah atau mengubah lewat panel master yang sama. */
export function HolidayCalendar({ def, saved, today }: { def: EntityDef; saved: Holiday[]; today: string }) {
  // Buka di tahun libur terdekat, supaya akhir tahun langsung menampilkan kalender tahun depan.
  const [year, setYear] = useState(() => Number((saved.find((row) => row.date >= today)?.date ?? today).slice(0, 4)));
  const [form, setForm] = useState<{ key: number; open: boolean; date: string; row: Holiday | null }>({ key: 0, open: false, date: '', row: null });
  const byDate = new Map(saved.map((row) => [row.date, row]));
  const inYear = saved.filter((row) => row.date.startsWith(`${year}-`));
  const active = inYear.filter((row) => row.isActive);

  return (
    <>
      <HolidayPdfImport saved={saved} onSaved={setYear} />
      <Card className="mb-5">
        <CardHeader icon={CalendarDays} title={`Kalender ${year}`}
          subtitle={<span aria-live="polite">{active.length ? `${active.length} hari libur` : 'Belum ada hari libur'} · klik tanggal untuk menambah atau mengubah</span>}
          actions={<>
            <IconButton icon={ChevronLeft} size="sm" label={`Lihat ${year - 1}`} onClick={() => setYear(year - 1)} />
            <IconButton icon={ChevronRight} size="sm" label={`Lihat ${year + 1}`} onClick={() => setYear(year + 1)} />
          </>} />
        <CardDivider />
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
                        // Hanya hari libur yang ikut urutan Tab; menambah lewat keyboard memakai tombol di daftar bawah.
                        tabIndex={row ? undefined : -1}
                        style={index ? undefined : { gridColumnStart: lead + 1 }}
                        aria-label={`${longDate.format(Date.parse(date))}${label ? `, ${label}` : ''}`}
                        aria-current={date === today ? 'date' : undefined}
                        onClick={() => setForm({ key: form.key + 1, open: true, date, row })}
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
      </Card>
      <MasterForm key={form.key} entity="holidays" row={form.row} options={{}} open={form.open} onClose={() => setForm({ ...form, open: false })}
        def={{ ...def, fields: def.fields.map((field) => (field.name === 'date' ? { ...field, defaultValue: form.date } : field)) }} />
    </>
  );
}
