import { ClipboardList } from 'lucide-react';
import Link from 'next/link';
import { getSupplierReadiness } from '@/lib/supplier-readiness';
import { poPeriodForDate, sapPoMonth } from '@ares/domain';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardHeader, CardDivider } from '@/components/ui/card';
import { Reveal } from '@/components/motion/reveal';
import { ManualOrderForm } from '@/components/picklist/manual-order-form';
import { ManualOrderImport } from '@/components/picklist/manual-order-import';
import { requirePermission, userPlantScope } from '@/lib/session';
import { notFound } from 'next/navigation';

export const dynamic = 'force-dynamic';

/**
 * Order manual (F-17).
 *
 * Tanggal kirim awal dihitung di server dalam zona pabrik, bukan di browser:
 * tablet di lantai produksi tidak selalu benar jamnya, dan nilai awal yang
 * berbeda antara server dan browser membuat React mengeluh saat hidrasi.
 */
export default async function PicklistBaruPage({ searchParams }: { searchParams: Promise<{ supplier?: string; date?: string }> }) {
  const user = await requirePermission('picklist.issue');
  userPlantScope(user);
  const params = await searchParams;
  let requestedDate: string | undefined;
  try { if (params.date) { poPeriodForDate(params.date); requestedDate = params.date; } } catch { /* Nilai URL tidak valid kembali ke saran jadwal. */ }
  const readiness = await getSupplierReadiness(requestedDate?.slice(0, 7) ?? sapPoMonth());
  const vendors = readiness.map(row => row.vendor);
  if (params.supplier && !vendors.some(vendor => vendor.sapVendorNo === params.supplier)) notFound();
  const initialVendor = vendors.find(vendor => vendor.sapVendorNo === params.supplier) ?? vendors[0];
  const besok = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const tanggalKirim = requestedDate ?? initialVendor?.suggestedDelivery?.deliveryDate ?? besok.toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Order Sheet', href: '/picklist' }, { label: 'Order manual' }]}
        title="Order manual"
        description="Terbitkan Order Sheet di luar cutoff — kanban dibuat satu per box"
        actions={<Link className="inline-flex min-h-11 items-center rounded-full border border-line px-5 text-sm font-semibold hover:bg-surface" href="/suppliers/readiness">Kesiapan Supplier</Link>}
      />

      <Reveal>
        <ManualOrderImport />
      </Reveal>

      <Reveal>
        <Card>
          <CardHeader
            icon={ClipboardList}
            title="Order baru"
            subtitle="Nomor Order Sheet diberikan saat terbit dan tidak pernah dipakai ulang"
          />
          <CardDivider />
          <ManualOrderForm vendors={vendors} defaultDeliveryDate={tanggalKirim} initialSupplierCode={initialVendor?.sapVendorNo} />
        </Card>
      </Reveal>
    </>
  );
}
