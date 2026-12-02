import Link from 'next/link';
import { notFound, unstable_rethrow } from 'next/navigation';
import { Building2 } from 'lucide-react';
import { sapPoMonth } from '@ares/domain';
import { ApiRequestError } from '@/lib/api';
import { requirePermission } from '@/lib/session';
import { getPoOverview } from '@/lib/queries';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardHeader, CardBody } from '@/components/ui/card';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';
import { ClickableRow } from '@/components/ui/clickable-row';
import { waktu } from '@/components/picklist/status';
import { PoNumberSelect } from '@/components/po/po-number-select';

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
  let overview: Awaited<ReturnType<typeof getPoOverview>>;
  try { overview = await getPoOverview(month); }
  catch (error) {
    unstable_rethrow(error);
    return <><PageHeader crumbs={[{ label: 'PO Supplier' }]} title="PO Supplier" /><Card className="p-6"><p role="alert" className="text-ng">{error instanceof ApiRequestError ? error.message : 'PO staging belum dapat dibaca.'}</p></Card></>;
  }
  const { suppliers } = overview;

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

      <Card className="mb-5"><CardBody>
        <form method="get" action="/po" className="flex flex-wrap items-end gap-4">
          <input type="hidden" name="status" value={status} />
          <label className="grid gap-2 text-sm font-semibold">Bulan berlaku PO<input type="month" name="month" defaultValue={month} required className="h-11 rounded-input border border-line bg-field px-4" /></label>
          <button className="h-11 rounded-full bg-accent px-5 text-sm font-semibold text-white">Tampilkan / perbarui</button>
        </form>
        <p className="mt-3 text-sm text-ink-muted">Dibaca langsung dari staging SAP · diperbarui {waktu(overview.readAt)}. Tidak perlu menarik PO secara manual.</p>
        {overview.issues.length > 0 && <details className="mt-3 text-sm text-warn"><summary>{overview.issues.length} item PO perlu diperiksa</summary>{overview.issues.map((issue, i) => <p key={i}>{issue.poNo}: {issue.reason}</p>)}</details>}
      </CardBody></Card>

      <Card>
        <CardHeader icon={Building2} title="Daftar supplier"
          subtitle={`${suppliers.length} supplier · ${ready.length} sudah ada PO · ${suppliers.length - ready.length} belum ada PO`} />
        <div className="flex flex-wrap gap-2 border-t border-line px-5 py-3">
          {Object.entries(STATUS).map(([value, label]) => (
            <Link key={value} href={href({ status: value === 'ALL' ? undefined : value })}
              className={`rounded-full border px-3 py-1.5 text-xs font-semibold ${status === value ? 'border-ink text-ink' : 'border-line text-ink-muted hover:border-ink'}`}>{label}</Link>
          ))}
        </div>
        <p className="px-5 pb-3 text-xs text-ink-soft">Pilih satu nomor PO untuk order tiap supplier bulan ini. Klik supplier untuk melihat rincian PO pilihan.</p>
        <Table scroll>
          <thead><tr>
            <Th sticky="left">Supplier</Th><Th>Status</Th><Th>Nomor PO</Th><Th align="right">Item</Th>
            <Th align="right">Qty PO</Th><Th align="right">Sudah dipesan</Th><Th align="right">Sisa</Th><Th>Dibaca</Th>
          </tr></thead>
          <tbody>
            {shown.length ? shown.map((s) => {
              const selectedItems = overview.items.filter(row => row.vendorId === s.id && row.sapPoNo === s.selectedPoNo);
              const total = (field: 'openQty' | 'orderedPcs' | 'remainingPcs') => selectedItems.reduce((sum, row) => sum + row[field], 0);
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
                <Td>{s.poNos.length ? <PoNumberSelect key={`${month}:${s.id}`} month={month} supplier={s.id} name={s.name}
                  poNos={s.poNos} activePoNos={[...new Set(overview.items.filter(row => row.vendorId === s.id && row.isActive).map(row => row.sapPoNo))]}
                  selectedPoNo={s.selectedPoNo} editable={user.permissions.includes('picklist.issue')} /> : '—'}</Td>
                <Td align="right">{s.selectedPoNo ? selectedItems.length : '—'}</Td>
                <Td align="right" className="tabular-nums">{s.selectedPoNo ? number(total('openQty')) : '—'}</Td>
                <Td align="right" className="tabular-nums">{s.selectedPoNo ? number(total('orderedPcs')) : '—'}</Td>
                <Td align="right" className="tabular-nums font-semibold">{s.selectedPoNo ? number(total('remainingPcs')) : '—'}</Td>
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
