'use client';

import { useEffect, useRef, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarRange, ChartGantt, ChevronLeft, ChevronRight, List, Maximize2, Minimize2 } from 'lucide-react';
import type { PicklistStatus } from '@ares/contracts';
import { orderSheetDisplayNo } from '@ares/domain';
import { Card, CardHeader } from '@/components/ui/card';
import { cn } from '@/components/ui/cn';
import { SelectSearch } from '@/components/ui/select-search';

interface Schedule {
  key: string;
  kind: 'PLANNED' | 'ACTUAL';
  id: number | string;
  picklistNo: string | null;
  revision: number;
  vendorName: string;
  status: PicklistStatus | null;
  arrivalAt: Date;
  endAt: Date;
  boxOrdered: number | null;
  truckStation: string | null;
  receiving?: boolean;
}

const views = { Timeline: ChartGantt, Daftar: List };
type Period = 'Harian' | 'Mingguan';
type View = Period | 'Daftar';
const tones = {
  'Rutin': { fill: 'bg-ink/[0.065]', dot: 'bg-ink-muted', badge: 'bg-ink-soft text-card' },
  'Menunggu': { fill: 'bg-live/15', dot: 'bg-live', badge: 'bg-live text-card' },
  'Lewat jadwal': { fill: 'bg-ng/15', dot: 'bg-ng', badge: 'bg-ng text-card' },
  'Diterima sebagian': { fill: 'bg-warn/15', dot: 'bg-warn', badge: 'bg-warn text-black' },
  'Sedang diterima': { fill: 'bg-warn/10', dot: 'bg-warn', badge: 'bg-warn text-black' },
  'Selesai': { fill: 'bg-ok/15', dot: 'bg-ok', badge: 'bg-ok text-black' },
};
function statusOf(row: Schedule, now: number): keyof typeof tones {
  if (row.kind === 'PLANNED') return 'Rutin';
  if (row.status === 'COMPLETE' || row.status === 'RECOVERED') return 'Selesai';
  if (row.status === 'PARTIAL') return 'Diterima sebagian';
  if (row.receiving) return 'Sedang diterima';
  return now > row.arrivalAt.getTime() ? 'Lewat jadwal' : 'Menunggu';
}

const zone = { timeZone: 'Asia/Jakarta' };
const iso = new Intl.DateTimeFormat('en-CA', zone);
const dayLabel = new Intl.DateTimeFormat('id-ID', { ...zone, weekday: 'short', day: 'numeric', month: 'short' });
const clock = new Intl.DateTimeFormat('id-ID', { ...zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const hour = 3600000;
const shift = (day: string, n: number) => new Date(Date.parse(day) + n * 24 * hour).toISOString().slice(0, 10);
const monday = (day: string) => shift(day, -((new Date(day).getUTCDay() + 6) % 7));
const button = 'inline-flex h-10 items-center justify-center gap-2 rounded-full px-3 text-sm font-semibold hover:bg-surface disabled:opacity-50';
function describe(row: Schedule, now: number, interactive: boolean) {
  const status = statusOf(row, now);
  const ref = row.picklistNo ? orderSheetDisplayNo(row.picklistNo, row.revision) : 'Jadwal rutin';
  const time = clock.format(row.arrivalAt);
  const title = [row.vendorName, ref, row.truckStation, time + ' – ' + clock.format(row.endAt), status].filter(Boolean).join(' · ');
  const link = (children: ReactNode, className: string) => interactive && row.kind === 'ACTUAL'
    ? <a href={'/picklist/' + row.id} title={title} aria-label={title} className={cn(className, 'hover:underline')}>{children}</a>
    : <span title={title} className={className}>{children}</span>;
  return { ...row, status, ref, time, link, day: iso.format(row.arrivalAt), tone: tones[status] };
}
type Row = ReturnType<typeof describe>;

function Timeline({ rows, date, now }: { rows: Row[]; date: string; now: number }) {
  if (!rows[0]) return null;
  const midnight = Date.parse(date + 'T00:00:00+07:00');
  const position = (ms: number) => (ms - midnight) / hour;
  const current = position(now);
  const showNow = current >= 0 && current < 24;
  const first = Math.max(0, Math.floor(Math.min(position(+rows[0].arrivalAt), showNow ? current : 24)) - 1);
  const last = Math.min(24, Math.max(first + 8, Math.ceil(Math.max(...rows.map(r => position(+r.endAt)), showNow ? current : 0)) + 1));
  const start = Math.min(first, last - 8);
  const span = last - start;
  const percent = (n: number) => ((n - start) / span * 100) + '%';
  const ticks = Array.from({ length: span }, (_, i) => start + i);
  const marker = showNow && <div className="pointer-events-none absolute inset-y-0 z-[1] w-px bg-ng/65" style={{ left: percent(current) }} />;
  return <div className="pr-5" style={{ minWidth: 280 + span * 76 }}>
    <div className="sticky top-0 z-20 flex h-12 items-stretch bg-card">
      <div className="sticky left-0 z-10 flex w-44 items-center bg-card pl-5 text-xs font-semibold text-ink-soft sm:w-72">
        Jadwal kedatangan
      </div>
      <div className="relative flex-1">
        {ticks.map(t => <span key={t} style={{ left: percent(t) }}
          className={cn('absolute top-4 text-xs font-medium tabular-nums text-ink-soft', showNow && Math.abs(t - current) < .8 && 'invisible')}>
          {String(t).padStart(2, '0')}:00
        </span>)}
        {showNow && <div style={{ left: percent(current) }} className="absolute bottom-0 h-5 w-px bg-ng/65">
          <span className={cn('absolute bottom-2 rounded-full bg-ng px-2.5 py-1 text-xs font-bold tabular-nums text-white',
            current > last - .5 ? '-translate-x-full' : current < start + .5 ? '' : '-translate-x-1/2')}>{clock.format(now)}</span>
        </div>}
      </div>
    </div>
    {rows.map(r => {
      const from = position(+r.arrivalAt);
      const duration = Math.min(24, position(+r.endAt)) - from;
      return <div key={r.key} className="group flex rounded-r-2xl transition-colors hover:bg-surface/60">
        <div className="sticky left-0 z-10 w-44 bg-card px-5 py-3.5 sm:w-72">
          {r.link(r.vendorName, 'block text-sm font-semibold leading-snug')}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-soft">
            <span className="inline-flex items-center gap-1.5"><span className={cn('size-2 rounded-full', r.tone.dot)} />{r.status}</span>
            <span>{r.kind === 'PLANNED' ? r.truckStation : r.ref}</span>
            {r.boxOrdered ? <span>{r.boxOrdered} kanban</span> : null}
            {duration < .8 && <strong>{r.time}</strong>}
          </div>
        </div>
        <div className="relative flex flex-1 items-center">
          <div className="h-1.5 w-full rounded-full bg-ink/[0.035]" />
          {ticks.map(t => <span key={t} className="absolute size-1 rounded-full bg-ink/15" style={{ left: percent(t) }} />)}
          {marker}
          <div className="absolute" style={{ left: percent(from), width: (100 * duration / span) + '%' }}>
            {r.link(duration >= .8 ? r.time : '', cn('relative flex h-9 min-w-1 items-center justify-center overflow-hidden rounded-full text-sm font-bold tabular-nums transition-shadow hover:shadow-sm', r.tone.fill))}
          </div>
        </div>
      </div>;
    })}
  </div>;
}

function ArrivalList({ rows }: { rows: Row[] }) {
  return <ol className="px-3 pb-3">
    {rows.map((r, i) => <li key={r.key}>
      {rows[i - 1]?.day !== r.day && <h3 className="sticky top-0 z-10 bg-card px-3 py-3 text-sm font-bold">{dayLabel.format(r.arrivalAt)}</h3>}
      {r.link(<>
        <strong className="text-base tabular-nums">{r.time}</strong>
        <span className="relative flex w-3 shrink-0 self-stretch items-center justify-center">
          <span className="absolute inset-y-0 w-px bg-line" />
          <span className={cn('relative size-2.5 rounded-full ring-4 ring-card', r.tone.dot)} />
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2 py-3.5">
          <span className="min-w-0">
            <strong className="block text-sm font-semibold">{r.vendorName}</strong>
            <span className="mt-1 block text-xs text-ink-soft">{[r.truckStation, r.ref, r.boxOrdered ? r.boxOrdered + ' kanban' : null].filter(Boolean).join(' · ')}</span>
          </span>
          <span className={cn('rounded-full px-3 py-1 text-xs font-medium', r.tone.fill)}>{r.status}</span>
        </span>
      </>, 'flex items-center gap-4 rounded-2xl px-3 transition-colors hover:bg-surface')}
    </li>)}
  </ol>;
}

function Week({ rows, dates, today, open }: { rows: Row[]; dates: string[]; today: string; open: (day: string) => void }) {
  const suppliers = new Map<string, Map<string, Row[]>>();
  for (const row of rows) {
    const days = suppliers.get(row.vendorName) ?? new Map<string, Row[]>();
    if (!days.has(row.day)) days.set(row.day, []);
    days.get(row.day)!.push(row);
    suppliers.set(row.vendorName, days);
  }
  const layout = 'grid grid-cols-[10rem_repeat(7,minmax(0,1fr))] sm:grid-cols-[15rem_repeat(7,minmax(0,1fr))]';
  return <div className="min-w-[800px] pr-4 pb-3 sm:min-w-[900px]">
    <div className={cn(layout, 'sticky top-0 z-20 bg-card text-xs font-semibold text-ink-soft')}>
      <div className="sticky left-0 z-10 flex items-center bg-card pl-5">{suppliers.size} supplier</div>
      {dates.map(day => <button key={day} onClick={() => open(day)} aria-current={day === today ? 'date' : undefined}
        aria-label={'Jadwal harian ' + dayLabel.format(new Date(day))}
        className={cn('rounded-t-2xl py-3 hover:text-live', day === today && 'bg-live/[0.06]')}>
        <span className={cn('inline-block rounded-full px-2 py-1', day === today && 'bg-live/15 text-live')}>
          {dayLabel.format(new Date(day))}
        </span>
      </button>)}
    </div>
    {[...suppliers].sort(([a], [b]) => a.localeCompare(b)).map(([name, days]) =>
      <div key={name} className={cn(layout, 'group relative rounded-r-2xl hover:bg-surface/60')}>
        <div className="sticky left-0 z-10 flex items-center bg-card px-5 py-3 text-sm font-semibold">{name}</div>
        {dates.map(day => <div key={day} className={cn('relative flex min-h-16 flex-col items-center justify-center gap-1.5 py-2',
          day === today && 'bg-live/[0.06] group-last:rounded-b-2xl')}>
          {days.get(day)?.map(r => <div key={r.key} className="w-full max-w-24 px-1">
            {r.link(<>{r.time}<span className="sr-only">{r.status}</span></>,
              cn('block rounded-full py-2 text-center text-sm font-bold tabular-nums', r.tone.badge))}
          </div>) ?? <span className="size-1 rounded-full bg-ink/10" />}
        </div>)}
      </div>)}
  </div>;
}

export function DeliveryGantt({ schedules, startDate, endDate, today: serverToday, interactive = true, plants, selectedPlant }: {
  schedules: Schedule[];
  startDate: string;
  endDate: string;
  today: string;
  interactive?: boolean;
  plants?: Array<{ value: string; label: string }>;
  selectedPlant?: string;
}) {
  const router = useRouter();
  const [pending, transition] = useTransition();
  const container = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const [now, setNow] = useState(0);
  const [timeline, setTimeline] = useState<Period>('Mingguan');
  const [view, setView] = useState<View>(() =>
    monday(startDate) === startDate && shift(startDate, 6) === endDate ? 'Mingguan' : 'Daftar');
  const [focus, setFocus] = useState<string>();
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 15000);
    const sync = () => setFull(document.fullscreenElement === container.current);
    document.addEventListener('fullscreenchange', sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('fullscreenchange', sync);
    };
  }, []);
  const today = now ? iso.format(now) : serverToday;
  const inRange = (d: string) => d >= startDate && d <= endDate;
  const date = focus && inRange(focus) ? focus : inRange(today) ? today : startDate;
  const week = monday(date);
  const dates = Array.from({ length: 7 }, (_, i) => shift(week, i));
  const daily = view === 'Harian';
  const weekly = view === 'Mingguan';
  const from = daily ? date : weekly ? week : startDate;
  const to = daily ? date : weekly ? shift(week, 6) : endDate;
  function load(start: string, end: string, plant = selectedPlant) {
    const params = new URLSearchParams({ start_date: start, end_date: end });
    if (plant && plant !== 'ALL') params.set('plant', plant);
    transition(() => router.replace('?' + params, { scroll: false }));
  }
  function navigate(day: string, nextView: View) {
    setFocus(day);
    setView(nextView);
    if (nextView !== 'Daftar') setTimeline(nextView);
    const start = monday(day);
    const end = shift(start, 6);
    if (!inRange(day) || (nextView === 'Mingguan' && (!inRange(start) || !inRange(end)))) load(start, end);
  }
  function move(direction: number) {
    if (view === 'Daftar') {
      const delta = direction * (1 + (Date.parse(to) - Date.parse(from)) / (hour * 24));
      setFocus(shift(from, delta));
      load(shift(from, delta), shift(to, delta));
    } else navigate(shift(date, direction * (weekly ? 7 : 1)), view);
  }
  function goToday() {
    if (view === 'Daftar') {
      setFocus(today);
      load(today, today);
    } else navigate(today, view);
  }
  const rows = schedules.map(r => describe(r, now, interactive))
    .filter(r => r.day >= from && r.day <= to)
    .sort((a, b) => +a.arrivalAt - +b.arrivalAt || a.vendorName.localeCompare(b.vendorName));
  const actual = rows.filter(r => r.kind === 'ACTUAL');
  const late = actual.filter(r => r.status === 'Lewat jadwal').length;
  const done = actual.filter(r => r.status === 'Selesai').length;
  const period = from === to ? dayLabel.format(new Date(from)) : dayLabel.format(new Date(from)) + ' – ' + dayLabel.format(new Date(to));
  return <div ref={container} className={full ? 'h-screen bg-shell p-3' : 'mt-5'}>
    <Card className={cn('flex min-w-0 flex-col overflow-hidden', full && 'h-full')}>
      <CardHeader icon={CalendarRange} title="Jadwal pengiriman supplier"
        subtitle={period + ' · ' + to.slice(0, 4) + ' · WIB'} className="flex-wrap"
        actions={<>
          {plants?.length && !full ? <div className="w-36">
            <SelectSearch name="plant" ariaLabel="Filter pabrik" options={plants.map(p => p.value === 'ALL' ? { ...p, label: 'Semua pabrik' } : p)}
              value={selectedPlant} required onValueChange={v => load(startDate, endDate, String(v))} />
          </div> : full && selectedPlant && <span>{selectedPlant === 'ALL' ? 'Semua pabrik' : selectedPlant}</span>}
          {interactive && <button className={button} aria-label={full ? 'Keluar layar penuh' : 'Layar penuh'}
            onClick={() => full ? document.exitFullscreen() : container.current?.requestFullscreen()}>
            {full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>}
        </>} />
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 pb-2 sm:px-6">
        <div className="flex rounded-2xl bg-surface p-1" role="group" aria-label="Tampilan jadwal">
          {(Object.keys(views) as (keyof typeof views)[]).map(key => {
            const Icon = views[key];
            const active = key === 'Timeline' ? view !== 'Daftar' : view === 'Daftar';
            return <button key={key} aria-pressed={active} disabled={pending}
              onClick={() => navigate(date, key === 'Timeline' ? timeline : key)}
              className={cn('flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold', active ? 'bg-card text-ink shadow-sm' : 'text-ink-soft hover:text-ink')}>
              <Icon size={16} className="hidden sm:block" />{key}
            </button>;
          })}
        </div>
        {view !== 'Daftar' && <div role="group" aria-label="Periode timeline" className="flex rounded-full bg-surface p-1">
          {(['Harian', 'Mingguan'] as const).map(mode => <button key={mode} disabled={pending}
            aria-pressed={mode === view} onClick={() => navigate(date, mode)}
            className={cn('rounded-full px-3 py-2 text-sm font-semibold', mode === view ? 'bg-card shadow-sm' : 'text-ink-soft hover:text-ink')}>
            {mode}
          </button>)}
        </div>}
        <fieldset disabled={pending} className="flex flex-wrap items-center gap-2">
          <button className={button} onClick={goToday}>{weekly ? 'Minggu ini' : 'Hari ini'}</button>
          <button className={button} aria-label="Periode sebelumnya" onClick={() => move(-1)}><ChevronLeft size={16} /></button>
          {view === 'Daftar' ? <form key={from + to} className="flex flex-wrap items-center gap-1" onSubmit={e => {
            e.preventDefault();
            const fields = new FormData(e.currentTarget);
            const a = String(fields.get('from'));
            const b = String(fields.get('to'));
            setFocus(a);
            load(a, b);
          }}>
            <input className={cn(button, 'bg-field')} aria-label="Tanggal mulai" type="date" name="from" defaultValue={from} required
              onChange={e => {
                const end = e.currentTarget.form?.elements.namedItem('to') as HTMLInputElement;
                end.min = e.target.value;
                end.max = e.target.value ? shift(e.target.value, 30) : '';
              }} />
            <input className={cn(button, 'bg-field')} aria-label="Tanggal akhir" type="date" name="to" min={from} max={shift(from, 30)} defaultValue={to} required />
            <button className={button}>Tampilkan</button>
          </form> : <input type="date" aria-label="Pilih tanggal" value={date} className={cn(button, 'bg-field')}
            onChange={e => { if (e.target.value) navigate(e.target.value, view); }} />}
          <button className={button} aria-label="Periode berikutnya" onClick={() => move(1)}><ChevronRight size={16} /></button>
        </fieldset>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2 px-6 py-3 text-[13px] tabular-nums text-ink-soft" aria-live="polite">
        <strong className="text-ink">{actual.length} Order Sheet</strong>
        <span className="inline-flex items-center gap-2"><span className="size-2 rounded-full bg-ok" />{done} selesai</span>
        <span className="inline-flex items-center gap-2"><span className="size-2 rounded-full bg-live" />{actual.length - done - late} menunggu / diproses</span>
        <span className="inline-flex items-center gap-2"><span className="size-2 rounded-full bg-ng" />{late} lewat jadwal</span>
        <span className="ml-auto inline-flex items-center gap-2"><span className="size-2 rounded-full bg-ink-muted" />{rows.length - actual.length} jadwal rutin</span>
      </div>
      <div key={view + from + to + selectedPlant} aria-busy={pending} className={cn('scroll-slim min-h-0 overflow-auto', full ? 'flex-1' : 'max-h-[65vh]', pending && 'opacity-50')}>
        {pending ? <p className="p-10 text-center text-ink-muted">Memuat jadwal…</p> : !rows.length
          ? <div className="p-10 text-center text-sm text-ink-soft">Belum ada jadwal pengiriman pada periode ini.
            {daily && <button className="mx-auto mt-3 block font-semibold text-ink underline" onClick={() => navigate(date, 'Mingguan')}>Lihat minggu ini</button>}
          </div>
          : daily ? <Timeline rows={rows} date={date} now={now} />
          : weekly ? <Week rows={rows} dates={dates} today={today} open={d => navigate(d, 'Harian')} />
          : <ArrivalList rows={rows} />}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 px-6 py-4 text-xs text-ink-muted">
        {daily && <span>Jadwal rutin berwarna abu-abu. Setiap Order Sheet ditampilkan selama 2 jam.</span>}
        {weekly && <span>Pilih tanggal untuk melihat jadwal harian. Jam abu-abu menandai jadwal rutin.</span>}
        {late > 0 && <span>Lewat jadwal berarti jam kedatangan sudah lewat dan penerimaan belum dimulai.</span>}
      </div>
    </Card>
  </div>;
}
