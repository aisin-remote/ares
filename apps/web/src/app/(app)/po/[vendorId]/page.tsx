import { notFound } from 'next/navigation';
import { PoItems } from '@/components/po/po-items';
import { matchesSearch, pageNumber, paginate, sapPoMonth, searchText } from '@ares/domain';
import { requirePermission } from '@/lib/session';
import { getPoOverview } from '@/lib/queries';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardBody } from '@/components/ui/card';
import { waktu } from '@/components/picklist/status';

export const dynamic = 'force-dynamic';

const number = (value: number) => value.toLocaleString('id-ID');

/** Item PO satu supplier pada satu bulan berlaku (F-44) beserta sisanya (F-19). */
export default async function PoVendorPage({
  params,
  searchParams,
}: {
  params: Promise<{ vendorId: string }>;
  searchParams: Promise<{ month?: string; q?: string; page?: string; group?: string }>;
}) {
  const user = await requirePermission('outbox.read');
  if (user.vendorId !== null) notFound();
  const vendorId = (await params).vendorId;
  if (!vendorId || vendorId.length > 16) notFound();
  const query = await searchParams;
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(query.month ?? '') ? query.month! : sapPoMonth();
  const { suppliers, items } = await getPoOverview(month, vendorId);
  const supplier = suppliers[0];
  if (!supplier) notFound();
  const q = searchText(query.q);
  const grouped = query.group === '1';
  const found = items.filter((row) => matchesSearch(q, row.sapPoNo, row.partNo, row.partName));
  // Dikelompokkan: halamannya per PO, supaya subtotal satu PO tidak terpotong.
  const poPage = paginate([...new Set(found.map((row) => row.sapPoNo))], pageNumber(query.page));
  const itemPage = paginate(found, pageNumber(query.page));
  const total = (field: 'openQty' | 'orderedPcs' | 'remainingPcs') => number(items.reduce((sum, row) => sum + row[field], 0));
  const inputClass = 'h-11 rounded-2xl border border-line bg-field px-3 text-[14px] text-ink outline-none focus:border-line-strong';

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'PO Supplier', href: `/po?month=${month}` }, { label: supplier.name }]}
        title={supplier.name}
        description={`Supplier ${supplier.sapVendorNo ?? '—'} · PO berlaku ${month}`}
      />

      <Card className="mb-5">
        <CardBody>
          <form action={`/po/${vendorId}`} method="get" className="flex flex-wrap items-end gap-4">
            <label className="grid gap-2 text-[12px] font-semibold text-ink-muted">Bulan berlaku PO
              <input type="month" name="month" defaultValue={month} required className={inputClass} />
            </label>
            <button className="h-11 rounded-full bg-accent px-5 text-sm font-semibold text-white">Tampilkan</button>
          </form>
        </CardBody>
      </Card>

      <div className="mb-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4 a-rise">
        {[
          {
            label: 'Jumlah PO',
            value: number(supplier.poNos.length),
            hint: supplier.poNos.length === 1
              ? <span className="font-mono text-ink-soft">PO {supplier.poNos[0]}</span>
              : <span>{number(items.length)} item pada bulan ini</span>,
          },
          { label: 'Qty PO', value: total('openQty'), hint: supplier.syncedAt ? `Dibaca dari staging ${waktu(supplier.syncedAt)}` : 'Belum ada PO pada bulan ini' },
          { label: 'Sudah dipesan', value: total('orderedPcs'), hint: 'Order Sheet yang tidak dibatalkan' },
          { label: 'Sisa', value: total('remainingPcs'), hint: 'Order boleh melebihi sisa PO' },
        ].map((metric) => (
          <Card key={metric.label} className="p-5">
            <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">{metric.label}</p>
            <div className="mt-3 break-words text-[26px] font-extrabold tabular-nums tracking-tight">{metric.value}</div>
            <p className="mt-2 text-xs leading-5 text-ink-muted">{metric.hint}</p>
          </Card>
        ))}
      </div>

      <PoItems rows={grouped ? found.filter((row) => poPage.data.includes(row.sapPoNo)) : itemPage.data}
        meta={grouped ? poPage.meta : itemPage.meta} total={items.length} found={found.length} q={q} grouped={grouped} month={month} />
    </>
  );
}
