import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Building2 } from 'lucide-react';
import { sapPoMonth } from '@ares/domain';
import type { PoSyncStatus } from '@ares/contracts';
import { apiFetch } from '@/lib/api';
import { requirePermission } from '@/lib/session';
import { getPoOverview } from '@/lib/queries';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardHeader } from '@/components/ui/card';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';
import { ClickableRow } from '@/components/ui/clickable-row';
import { waktu } from '@/components/picklist/status';
import { PoSync } from '@/components/po/po-sync';

export const dynamic = 'force-dynamic';

const number = (value: number) => value.toLocaleString('id-ID');
const STATUS: Record<string, string> = { ALL: 'Semua supplier', READY: 'Sudah ada PO', MISSING: 'Belum ada PO' };
type Params = { month?: string; status?: string };

/**
 * Daftar PO per bulan berlaku (F-44): supplier mana yang PO-nya sudah terbit.
 * Rincian item dan sisanya (F-19) ada di /po/[vendorId].
 */
export default async function PoOverviewPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requirePermission('outbox.read');
  if (user.vendorId !== null) notFound();
  const params = await searchParams;
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month ?? '') ? params.month! : sapPoMonth();
  const status = params.status && STATUS[params.status] ? params.status : 'ALL';
  const [{ suppliers }, poStatus] = await Promise.all([
    getPoOverview(month),
    apiFetch<PoSyncStatus>(`/sap/po/status?month=${month}`),
  ]);

  const ready = suppliers.filter((s) => s.itemCount > 0);
  // Yang sudah punya PO di atas; urutan nama dari query tetap terjaga (sort stabil).
  const shown = suppliers
    .filter((s) => status === 'ALL' || (status === 'READY') === s.itemCount > 0)
    .sort((a, b) => Number(b.itemCount > 0) - Number(a.itemCount > 0));
  const href = (overrides: Partial<Params>) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...params, month, ...overrides })) if (value) query.set(key, value);
    return `/po?${query}`;
  };

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'PO Supplier' }]}
        title="PO Supplier"
        description="Pilih bulan untuk melihat PO supplier dan sisa qty yang bisa dipesan."
      />

      <PoSync key={month} status={poStatus} supplierFilter={status}
        canSync={user.permissions.includes('sap.po.sync')}
        canSchedule={user.permissions.includes('setting.write')} />

      <Card>
        <CardHeader icon={Building2} title="Daftar supplier"
          subtitle={`${suppliers.length} supplier · ${ready.length} sudah ada PO · ${suppliers.length - ready.length} belum ada PO`} />
        <div className="flex flex-wrap gap-2 border-t border-line px-5 py-3">
          {Object.entries(STATUS).map(([value, label]) => (
            <Link key={value} href={href({ status: value === 'ALL' ? undefined : value })}
              className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${status === value ? 'border-ink text-ink' : 'border-line text-ink-muted hover:border-ink'}`}>{label}</Link>
          ))}
        </div>
        <p className="px-5 pb-3 text-xs text-ink-soft">Klik supplier yang sudah ada PO untuk melihat rincian. Sisa qty sudah dikurangi pesanan ARES yang tidak dibatalkan.</p>
        <Table scroll>
          <thead><tr>
            <Th sticky="left">Supplier</Th><Th>Status</Th><Th>Nomor PO</Th><Th align="right">Item</Th>
            <Th align="right">Qty PO</Th><Th align="right">Sudah dipesan</Th><Th align="right">Sisa</Th><Th>Tarik terakhir</Th>
          </tr></thead>
          <tbody>
            {shown.length ? shown.map((s) => {
              const cells = <>
                <Td sticky="left" strong>
                  {s.itemCount
                    ? <Link href={`/po/${s.id}?month=${month}`} className="block min-w-40 hover:underline">{s.name}</Link>
                    : <span className="block min-w-40">{s.name}</span>}
                  <span className="text-xs font-normal text-ink-muted">{s.sapVendorNo ?? '—'}</span>
                </Td>
                <Td>
                  <span className={`inline-flex whitespace-nowrap rounded-full border px-2.5 py-1 text-xs font-semibold ${s.itemCount ? 'border-ok/40 bg-ok/10 text-ok' : 'border-warn/40 bg-warn/10 text-warn'}`}>
                    {s.itemCount ? 'Sudah ada PO' : 'Belum ada PO'}
                  </span>
                </Td>
                <Td className="font-mono text-[13px]">{s.poNos.length ? s.poNos.join(', ') : '—'}</Td>
                <Td align="right">{s.itemCount || '—'}</Td>
                <Td align="right" className="tabular-nums">{s.itemCount ? number(s.openQty) : '—'}</Td>
                <Td align="right" className="tabular-nums">{s.itemCount ? number(s.orderedPcs) : '—'}</Td>
                <Td align="right" className="tabular-nums font-semibold">{s.itemCount ? number(s.remainingPcs) : '—'}</Td>
                <Td className="whitespace-nowrap">{s.syncedAt ? waktu(s.syncedAt) : '—'}</Td>
              </>;
              return s.itemCount
                ? <ClickableRow key={s.id} href={`/po/${s.id}?month=${month}`}>{cells}</ClickableRow>
                : <Tr key={s.id}>{cells}</Tr>;
            }) : <EmptyState colSpan={8}>Tidak ada supplier untuk filter ini.</EmptyState>}
          </tbody>
        </Table>
      </Card>
    </>
  );
}
