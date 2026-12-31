import Link from 'next/link';
import { notFound, unstable_rethrow } from 'next/navigation';
import { CheckCircle2, CircleAlert, MinusCircle, ClipboardCheck } from 'lucide-react';
import { sapPoMonth } from '@ares/domain';
import { requirePermission } from '@/lib/session';
import { getSupplierReadiness, readinessOrderHref } from '@/lib/supplier-readiness';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardBody, CardHeader } from '@/components/ui/card';

export const dynamic = 'force-dynamic';
export default async function SupplierReadinessDetail({ params, searchParams }: { params: Promise<{ code: string }>; searchParams: Promise<{ month?: string }> }) {
  await requirePermission('picklist.issue');
  const { code } = await params, query = await searchParams;
  if (!code || code.length > 16) notFound();
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(query.month ?? '') ? query.month! : sapPoMonth();
  let rows;
  try { rows = await getSupplierReadiness(month); }
  catch (error) { unstable_rethrow(error); return <Card className="p-6"><p role="alert">Kesiapan supplier belum dapat diperiksa. Coba muat ulang.</p></Card>; }
  const row = rows.find(item => item.vendor.sapVendorNo === code);
  if (!row) notFound();
  return <>
    <PageHeader crumbs={[{ label: 'Master Data' }, { label: 'Supplier', href: '/master/vendors' }, { label: 'Kesiapan Supplier', href: `/suppliers/readiness?month=${month}` }, { label: code }]} title={row.vendor.name} description={`Supplier ${code} · pengiriman ${month}`} />
    <Card className="mb-5"><CardBody>
      <form method="get" className="mb-5 flex flex-wrap items-end gap-3"><label className="grid gap-2 text-sm font-semibold">Bulan pengiriman<input className="h-11 rounded-input border border-line bg-field px-4" type="month" name="month" defaultValue={month} required /></label><button className="h-11 rounded-full border border-line px-5 text-sm font-semibold hover:bg-surface">Periksa ulang</button></form>
      <p className="text-lg font-bold">{row.ready ? 'Supplier siap untuk membuat order' : `Langkah berikutnya: ${row.next?.label ?? 'lengkapi pengaturan supplier'}`}</p>
      <p className="mb-4 mt-2 text-sm text-ink-muted">{row.ready ? 'Pilih part yang tercantum di PO aktif pada form order manual.' : row.next?.detail}</p>
      <Link className="inline-flex min-h-11 items-center rounded-full bg-accent px-5 text-sm font-semibold text-white" href={row.ready ? readinessOrderHref(row.vendor) : row.next?.href ?? `/master/vendors?q=${code}`}>{row.ready ? 'Buat Order Manual' : row.next?.action ?? 'Atur supplier'}</Link>
      <p className="mt-3 text-xs text-ink-muted">Setelah menyimpan pengaturan, kembali ke halaman ini lalu pilih Periksa ulang.</p>
    </CardBody></Card>
    <Card><CardHeader icon={ClipboardCheck} title="Checklist kesiapan" subtitle="Pengeditan tetap dilakukan pada menu masing-masing." />
      <ol className="divide-y divide-line">{row.steps.map(step => {
        const done = step.status === 'READY', skip = step.status === 'SKIPPED';
        const Icon = done ? CheckCircle2 : skip ? MinusCircle : CircleAlert;
        return <li key={step.key} className="flex flex-wrap items-start gap-4 px-6 py-5">
          <Icon aria-hidden className={`mt-0.5 size-5 shrink-0 ${done ? 'text-ok' : skip ? 'text-ink-muted' : 'text-warn'}`} />
          <div className="min-w-48 flex-1"><p className="font-semibold">{step.label}<span className={`ml-3 text-xs ${done ? 'text-ok' : skip ? 'text-ink-muted' : 'text-warn'}`}>{done ? 'Lengkap' : skip ? 'Dilewati' : step.status === 'UNKNOWN' ? 'Belum terverifikasi' : 'Perlu dilengkapi'}</span></p><p className="mt-1 text-sm text-ink-muted">{step.detail}</p>{step.key === 'kanban' && !done && !skip && <Link className="mt-2 inline-block text-sm underline" href={`/master/vendorParts?q=${code}`}>Part tanpa kanban? Atur mode di Part Supplier</Link>}</div>
          {!skip && <Link className="inline-flex min-h-10 items-center rounded-full border border-line px-4 text-sm font-semibold hover:bg-surface" href={step.href}>{done ? 'Lihat pengaturan' : step.action}</Link>}
        </li>;
      })}</ol>
    </Card>
  </>;
}
