import Link from 'next/link';
import { Activity, AlertTriangle, Ban, CheckCircle2, ScrollText, Workflow } from 'lucide-react';
import { logAdvice, logProcess } from '@ares/domain';
import { SYSTEM_LOG_DAYS } from '@ares/contracts';
import { ResolveErrors } from '@/components/log/resolve-errors';
import { waktu } from '@/components/picklist/status';
import { Reveal } from '@/components/motion/reveal';
import { Card, CardHeader } from '@/components/ui/card';
import { cn } from '@/components/ui/cn';
import { PageHeader } from '@/components/ui/page-header';
import { EmptyState, Table, Td, Th, Tr } from '@/components/ui/table';
import { requirePermission } from '@/lib/session';
import {
  ACTIVITY_GROUPS, countOpenErrors, listActivities, listSystemLogs, type ActivityGroup, type SystemLogRow,
} from '@/lib/system-log';

export const dynamic = 'force-dynamic';

const PER_PAGE = 25;

const TABS = {
  error: { label: 'Error', icon: AlertTriangle, hint: 'Error yang sama digabung jadi satu baris. Yang sudah normal lagi akan selesai sendiri.',
    empty: 'Tidak ada error yang perlu ditangani.' },
  ditolak: { label: 'Ditolak', icon: Ban, hint: 'Tindakan pengguna yang ditolak karena belum memenuhi syarat.',
    empty: 'Belum ada tindakan yang ditolak.' },
  proses: { label: 'Proses otomatis', icon: Workflow, hint: 'Hasil proses yang dijalankan ARES sendiri.',
    empty: 'Belum ada hasil proses otomatis.' },
  aktivitas: { label: 'Aktivitas', icon: Activity, hint: 'Siapa mengubah apa, dan kapan.',
    empty: 'Belum ada aktivitas.' },
} as const;
type Tab = keyof typeof TABS;
const LEVELS = { error: 'ERROR', ditolak: 'WARN', proses: 'INFO' } as const;

const INPUT = 'h-10 rounded-xl border border-line bg-field px-3 text-[14px] text-ink outline-none focus:border-line-strong';

type Search = Partial<Record<'tab' | 'status' | 'jenis' | 'q' | 'from' | 'to' | 'page', string | string[]>>;

/** Tanggal layar adalah hari WIB; `addDays` 1 dipakai untuk batas akhir yang ikut dihitung. */
function wibDay(value: string, addDays = 0): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00+07:00`);
  return Number.isNaN(date.getTime()) ? undefined : new Date(date.getTime() + addDays * 86_400_000);
}

/** F-54/F-55: satu tempat untuk melihat error, proses otomatis, dan aktivitas pengguna. */
export default async function SystemLogPage({ searchParams }: { searchParams: Promise<Search> }) {
  const user = await requirePermission('log.read');
  const sp = await searchParams;
  const text = (key: keyof Search) => (typeof sp[key] === 'string' ? sp[key].trim() : '');
  const tab: Tab = Object.hasOwn(TABS, text('tab')) ? (text('tab') as Tab) : 'error';
  const done = tab === 'error' && text('status') === 'selesai';
  const group = tab === 'aktivitas' && Object.hasOwn(ACTIVITY_GROUPS, text('jenis')) ? (text('jenis') as ActivityGroup) : undefined;
  const q = text('q').slice(0, 64);
  const from = wibDay(text('from')) ? text('from') : '';
  const to = wibDay(text('to')) ? text('to') : '';
  const page = Math.min(10_000, Math.max(1, Math.trunc(Number(text('page'))) || 1));
  const filter = { q, from: wibDay(from), until: wibDay(to, 1), page, perPage: PER_PAGE };

  const [open, logs, activities] = await Promise.all([
    countOpenErrors(),
    tab === 'aktivitas' ? null : listSystemLogs({ ...filter, level: LEVELS[tab], done }),
    tab === 'aktivitas' ? listActivities({ ...filter, group }) : null,
  ]);
  const total = (logs ?? activities)!.total;
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));

  const href = (next: { tab?: Tab; status?: string; page?: number }) => {
    const target = next.tab ?? tab;
    const params = new URLSearchParams();
    if (target !== 'error') params.set('tab', target);
    if (target === 'error' && (next.status ?? (done ? 'selesai' : '')) === 'selesai') params.set('status', 'selesai');
    if (target === 'aktivitas' && group) params.set('jenis', group);
    if (q) params.set('q', q);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (next.page && next.page > 1) params.set('page', String(next.page));
    return params.size ? `/log?${params}` : '/log';
  };
  const openIds = tab === 'error' && !done && user.permissions.includes('log.resolve') ? logs!.rows.map((row) => row.id) : [];

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Setting' }, { label: 'Log Sistem' }]}
        title="Log Sistem"
        description={`Catatan error, proses otomatis, dan aktivitas pengguna. Error dan proses disimpan ${SYSTEM_LOG_DAYS} hari.`}
      />

      <nav aria-label="Jenis catatan" className="mb-4 flex flex-wrap gap-2">
        {(Object.keys(TABS) as Tab[]).map((key) => {
          const { label, icon: Icon } = TABS[key];
          return (
            <Link key={key} href={href({ tab: key, status: '' })} aria-current={tab === key ? 'page' : undefined}
              className={cn('inline-flex h-10 items-center gap-2 rounded-full border px-4 text-[13px] font-semibold transition-colors',
                tab === key ? 'border-ink bg-surface text-ink' : 'border-line text-ink-muted hover:border-ink hover:text-ink')}>
              <Icon className="size-4 shrink-0" strokeWidth={1.9} aria-hidden />
              {label}
              {key === 'error' && open > 0 ? (
                <span className="tabular rounded-full bg-ng/10 px-2 py-0.5 text-[12px] text-ng">{open}<span className="sr-only"> belum selesai</span></span>
              ) : null}
            </Link>
          );
        })}
      </nav>

      <Card className="mb-5 p-4">
        <form action="/log" method="get" className="flex flex-wrap items-end gap-3">
          {tab !== 'error' ? <input type="hidden" name="tab" value={tab} /> : null}
          {done ? <input type="hidden" name="status" value="selesai" /> : null}
          <label className="grid w-full gap-1 text-[12px] font-semibold text-ink-muted sm:w-72">
            Cari
            <input type="search" name="q" defaultValue={q} maxLength={64} className={INPUT}
              placeholder={tab === 'aktivitas' ? 'Nama atau nomor dokumen' : 'Pesan, kode error, atau nomor dokumen'} />
          </label>
          {tab === 'aktivitas' ? (
            <label className="grid gap-1 text-[12px] font-semibold text-ink-muted">
              Data
              <select name="jenis" defaultValue={group ?? ''} className={INPUT}>
                <option value="">Semua</option>
                {Object.entries(ACTIVITY_GROUPS).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
              </select>
            </label>
          ) : null}
          <label className="grid gap-1 text-[12px] font-semibold text-ink-muted">
            Dari tanggal
            <input type="date" name="from" defaultValue={from} className={INPUT} />
          </label>
          <label className="grid gap-1 text-[12px] font-semibold text-ink-muted">
            Sampai tanggal
            <input type="date" name="to" defaultValue={to} className={INPUT} />
          </label>
          <button className="h-10 rounded-full bg-accent px-4 text-[13px] font-semibold text-white">Terapkan</button>
          {q || from || to || group ? (
            <Link href={tab === 'error' ? (done ? '/log?status=selesai' : '/log') : `/log?tab=${tab}`}
              className="h-10 px-2 py-2.5 text-[13px] font-semibold text-ink-muted hover:text-ink">Hapus filter</Link>
          ) : null}
        </form>
      </Card>

      <Reveal>
        <Card>
          <CardHeader
            icon={ScrollText}
            title={tab === 'error' ? (done ? 'Error yang sudah selesai' : 'Error yang belum selesai') : TABS[tab].label}
            subtitle={`${total.toLocaleString('id-ID')} catatan. ${TABS[tab].hint}`}
          />
          {tab === 'error' ? (
            <div className="flex flex-wrap items-center gap-1.5 px-6 pb-4">
              {[['', 'Belum selesai'], ['selesai', 'Sudah selesai']].map(([value, label]) => (
                <Link key={value} href={href({ status: value })} aria-current={done === (value === 'selesai') ? 'page' : undefined}
                  className={cn('rounded-full border px-3 py-1 text-[12px] font-semibold transition-colors',
                    done === (value === 'selesai') ? 'border-ink bg-surface text-ink' : 'border-line text-ink-muted hover:border-ink hover:text-ink')}>
                  {label}
                </Link>
              ))}
              {openIds.length > 1 ? <span className="ml-auto"><ResolveErrors ids={openIds} label={`Tandai ${openIds.length} selesai`} /></span> : null}
            </div>
          ) : null}
          {activities ? (
            <Table>
              <thead><tr><Th>Waktu</Th><Th>Pengguna</Th><Th>Aktivitas</Th><Th>Dokumen</Th><Th>Keterangan</Th></tr></thead>
              <tbody>
                {activities.rows.length === 0 ? <EmptyState colSpan={5}>{TABS.aktivitas.empty}</EmptyState> : activities.rows.map((row) => (
                  <Tr key={row.id}>
                    <Td className="tabular whitespace-nowrap">{waktu(row.at)}</Td>
                    <Td className="whitespace-nowrap">{row.user}</Td>
                    <Td strong>{row.title}</Td>
                    <Td><DocumentLink document={row.document} /></Td>
                    <Td className="max-w-[420px] break-words text-[13px]">{row.detail ?? '—'}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <Table>
              <thead><tr>
                <Th>Waktu</Th><Th>{tab === 'ditolak' ? 'Menu' : 'Proses'}</Th><Th>Keterangan</Th>
                {tab === 'error' ? <Th>Status</Th> : null}
              </tr></thead>
              <tbody>
                {logs!.rows.length === 0 ? (
                  <EmptyState colSpan={4}>{q || from || to ? 'Tidak ada catatan pada filter ini.' : done ? 'Belum ada error yang selesai.' : TABS[tab].empty}</EmptyState>
                ) : logs!.rows.map((row) => <LogRow key={row.id} row={row} error={tab === 'error'} canResolve={openIds.length > 0} />)}
              </tbody>
            </Table>
          )}
        </Card>
      </Reveal>

      {pages > 1 ? (
        <p className="mt-5 text-[14px] text-ink-muted">
          Halaman {page} dari {pages}
          {page > 1 ? <Link href={href({ page: page - 1 })} className="ml-4 font-semibold text-ink">Sebelumnya</Link> : null}
          {page < pages ? <Link href={href({ page: page + 1 })} className="ml-4 font-semibold text-ink">Berikutnya</Link> : null}
        </p>
      ) : null}
    </>
  );
}

function DocumentLink({ document }: { document?: { label: string; href?: string } }) {
  if (!document) return <>—</>;
  return document.href
    ? <Link href={document.href} className="tabular whitespace-nowrap font-semibold text-ink underline underline-offset-4">{document.label}</Link>
    : <>{document.label}</>;
}

function LogRow({ row, error, canResolve }: { row: SystemLogRow; error: boolean; canResolve: boolean }) {
  const process = logProcess(row.source, row.path);
  const technical = [
    row.path ? `Alamat: ${row.path}` : null, `Sumber: ${row.source}`, `Nomor log: ${row.id}`, row.detail,
  ].filter(Boolean).join('\n');
  return (
    <Tr>
      <Td className="tabular whitespace-nowrap align-top">
        {waktu(row.lastAt)}
        {row.hits > 1 ? (
          <span className="block text-[12px] text-ink-muted">{row.hits.toLocaleString('id-ID')} kali sejak {waktu(row.firstAt)}</span>
        ) : null}
      </Td>
      <Td strong className="min-w-48 align-top">
        {process.href ? <Link href={process.href} className="underline underline-offset-4">{process.label}</Link> : process.label}
        {row.document ? <span className="mt-1 block text-[13px] font-normal"><DocumentLink document={row.document} /></span> : null}
        {row.user ? <span className="mt-1 block text-[12px] font-normal text-ink-muted">{row.user}</span> : null}
      </Td>
      <Td className="w-full min-w-72 align-top">
        <p className="break-words text-ink">{row.message}</p>
        {error ? <p className="mt-1 text-[13px] text-ink-muted">{logAdvice(row.source, row.message, row.detail)}</p> : null}
        {error || row.detail ? (
          <details className="mt-2 text-[13px]">
            <summary className="cursor-pointer font-semibold text-ink-muted hover:text-ink">{error ? 'Detail teknis' : 'Rincian'}</summary>
            <pre className="scroll-slim mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-surface p-3 text-[12px] text-ink-soft">{error ? technical : row.detail}</pre>
          </details>
        ) : null}
      </Td>
      {error ? (
        <Td className="whitespace-nowrap align-top">
          {row.resolvedAt ? (
            <span className="inline-flex items-start gap-1.5 text-[13px] text-ok">
              <CheckCircle2 className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />
              <span>{row.resolvedBy ? `Selesai oleh ${row.resolvedBy}` : 'Normal lagi'}
                <span className="block text-[12px] text-ink-muted">{waktu(row.resolvedAt)}</span></span>
            </span>
          ) : canResolve ? <ResolveErrors ids={[row.id]} /> : <span className="text-[13px] font-semibold text-ng">Belum selesai</span>}
        </Td>
      ) : null}
    </Tr>
  );
}
