import Link from 'next/link';
import { ReminderBadges } from './reminder-badges';
import { ArrowUpRight, CheckCircle2, ClipboardList } from 'lucide-react';
import { PICKLIST_STATUSES, type PicklistStatus } from '@ares/contracts';
import type { getDashboardSummary } from '@/lib/queries';
import { STATUS_LABEL } from '@/components/picklist/status';
import { Card } from '@/components/ui/card';
import { cn } from '@/components/ui/cn';

const colors: Record<PicklistStatus, string> = {
  ISSUED: 'bg-ink-soft',
  DOWNLOADED: 'bg-live',
  SHIPPED: 'bg-warn',
  PARTIAL: 'bg-warn/60',
  COMPLETE: 'bg-ok',
  RECOVERED: 'bg-ok/60',
  CANCELLED: 'bg-ink-muted',
};

type Overview = Pick<Awaited<ReturnType<typeof getDashboardSummary>>,
  'picklistHariIni' | 'totalPicklistHariIni' | 'supplierTertinggal'>;

export function OrderOverview({ summary }: { summary: Overview }) {
  const total = summary.totalPicklistHariIni;
  const statuses = PICKLIST_STATUSES
    .map(status => ({ status, count: summary.picklistHariIni[status] ?? 0 }))
    .filter(item => item.count > 0);
  // Satu Order Sheet bisa memiliki dua pengingat. Jangan menjumlahkan keduanya.
  const suppliers = [...summary.supplierTertinggal].sort((a, b) =>
    b.belumKonfirmasi - a.belumKonfirmasi || b.belumUnduh - a.belumUnduh);

  return <Card className="grid gap-6 p-5 sm:p-6 xl:grid-cols-[2fr_3fr] xl:gap-10">
    <div className="flex min-w-0 flex-col">
      <h2 className="text-[17px] font-bold tracking-tight">Order Sheet hari ini</h2>
      {total ? <div className="my-auto py-4">
        <div className="flex items-baseline gap-2">
          <strong className="text-4xl font-bold tracking-tight tabular-nums">{total}</strong>
          <span className="text-sm text-ink-soft">dokumen terbit</span>
        </div>
        <div className="mt-4 flex h-2.5 gap-1 overflow-hidden rounded-full" aria-hidden>
          {statuses.map(({ status, count }) => <span key={status} className={colors[status]} style={{ flex: count }} />)}
        </div>
        <dl className="mt-4 grid gap-x-5 gap-y-2 text-[13px] sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
          {statuses.map(({ status, count }) => <div key={status} className="flex items-center justify-between gap-2">
            <dt className="flex items-center gap-2 text-ink-soft">
              <span className={cn('size-2 shrink-0 rounded-full', colors[status])} />{STATUS_LABEL[status]}
            </dt>
            <dd className="font-semibold tabular-nums">{count}</dd>
          </div>)}
        </dl>
      </div> : <div className="my-auto flex items-center gap-3 py-5 text-sm text-ink-soft">
        <span className="grid size-11 shrink-0 place-items-center rounded-2xl bg-surface"><ClipboardList size={21} aria-hidden /></span>
        Belum ada Order Sheet yang terbit hari ini.
      </div>}
      <Link href="/picklist" className="inline-flex w-fit items-center gap-1 text-sm font-semibold text-live hover:underline">
        Lihat semua Order Sheet <ArrowUpRight size={16} aria-hidden />
      </Link>
    </div>
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[17px] font-bold tracking-tight">Supplier perlu tindak lanjut</h2>
        {suppliers.length > 0 && <span className="rounded-full bg-surface px-2.5 py-0.5 text-sm font-semibold tabular-nums">{suppliers.length}</span>}
      </div>
      {suppliers.length ? <>
        <p className="mt-1 text-[13px] text-ink-soft">Pilih badge untuk melihat Order Sheet aktif dari semua tanggal.</p>
        <ul className="scroll-slim mt-4 grid max-h-72 gap-2 overflow-y-auto">
          {suppliers.map(row => <li key={row.vendorId} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface px-4 py-3">
            <span className="min-w-0 flex-1 basis-40 break-words text-sm font-semibold">{row.vendorName}</span>
            <ReminderBadges supplier={row} />
          </li>)}
        </ul>
      </> : <p className="flex items-center gap-2 py-5 text-sm text-ink-soft">
        <CheckCircle2 className="shrink-0 text-ok" size={20} aria-hidden />Tidak ada supplier yang perlu ditindaklanjuti.
      </p>}
    </div>
  </Card>;
}
