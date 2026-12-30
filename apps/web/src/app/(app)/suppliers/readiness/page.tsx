import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';
import { ClipboardCheck } from 'lucide-react';
import { matchesSearch, pageNumber, paginate, sapPoMonth, searchText } from '@ares/domain';
import { requirePermission } from '@/lib/session';
import { getSupplierReadiness, readinessOrderHref } from '@/lib/supplier-readiness';
import { LiveSearch } from '@/components/ui/live-search';
import { Pagination } from '@/components/ui/pagination';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';

export const dynamic = 'force-dynamic';
export default async function SupplierReadinessPage({ searchParams }: { searchParams: Promise<{ month?: string; q?: string; page?: string }> }) {
  await requirePermission('picklist.issue');
  const params = await searchParams;
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(params.month ?? '') ? params.month! : sapPoMonth();
  let rows;
  try { rows = await getSupplierReadiness(month); }
  catch (error) { unstable_rethrow(error); return <><PageHeader crumbs={[{ label: 'Kesiapan Supplier' }]} title="Kesiapan Supplier" /><Card className="p-6"><p role="alert">Data supplier belum dapat diperiksa. Coba muat ulang setelah koneksi staging tersedia.</p></Card></>; }
  const q = searchText(params.q);
  const { data: shown, meta } = paginate(rows.filter(row => matchesSearch(q, row.vendor.name, row.vendor.sapVendorNo)), pageNumber(params.page));
  return <>
    <PageHeader crumbs={[{ label: 'Master Data' }, { label: 'Supplier', href: '/master/vendors' }, { label: 'Kesiapan Supplier' }]} title="Kesiapan Supplier" description="Cek yang belum lengkap, lanjutkan langkah berikutnya, lalu buat order." />
    <Card className="mb-5"><CardBody><form className="flex flex-wrap items-end gap-4" method="get">
      <label className="grid gap-2 text-sm font-semibold">Bulan pengiriman<input className="h-11 rounded-input border border-line bg-field px-4" type="month" name="month" defaultValue={month} required /></label>
      {q ? <input type="hidden" name="q" value={q} /> : null}
      <button className="h-11 rounded-full bg-accent px-5 text-sm font-semibold text-white">Periksa ulang</button>
    </form></CardBody></Card>
    <Card><CardHeader icon={ClipboardCheck} title="Daftar kesiapan" subtitle={`${rows.filter(row => row.ready).length} siap order · ${rows.length} supplier aktif dari SAP`} />
      <div className="px-6 pb-5"><LiveSearch placeholder="Cari nama atau kode supplier" /></div>
      <Table scroll><thead><tr><Th>Supplier</Th><Th>Status</Th><Th>Langkah berikutnya</Th><Th>Aksi</Th></tr></thead><tbody>
        {shown.length ? shown.map(row => <Tr key={row.vendor.sapVendorNo}>
          <Td strong><Link className="hover:underline" href={`/suppliers/readiness/${row.vendor.sapVendorNo}?month=${month}`}>{row.vendor.name}</Link><span className="block text-xs font-normal text-ink-muted">{row.vendor.sapVendorNo}</span></Td>
          <Td><span className={row.ready ? 'font-semibold text-ok' : 'font-semibold text-warn'}>{row.ready ? 'Siap order' : 'Perlu dilengkapi'}</span><span className="block text-xs text-ink-muted">{row.steps.filter(step => step.status === 'READY' || step.status === 'SKIPPED').length}/5 pemeriksaan selesai</span></Td>
          <Td>{row.next?.label ?? 'Buat order untuk part yang memiliki sisa PO.'}</Td>
          <Td><Link className="inline-flex min-h-10 items-center rounded-full border border-line px-4 text-sm font-semibold hover:bg-surface" href={row.ready ? readinessOrderHref(row.vendor) : `/suppliers/readiness/${row.vendor.sapVendorNo}?month=${month}`}>{row.ready ? 'Buat order' : 'Lihat kesiapan'}</Link></Td>
        </Tr>) : <EmptyState colSpan={4}>Supplier tidak ditemukan.</EmptyState>}
      </tbody></Table>
      <Pagination meta={meta} />
    </Card>
  </>;
}
