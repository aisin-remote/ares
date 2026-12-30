import { redirect } from 'next/navigation';
import { PackageSearch } from 'lucide-react';
import { listVendorPartsForVendor } from '@/lib/queries';
import { getSessionUser } from '@/lib/session';
import { pageNumber, searchText } from '@ares/domain';
import { LiveSearch } from '@/components/ui/live-search';
import { Pagination } from '@/components/ui/pagination';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardHeader } from '@/components/ui/card';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';
import { Reveal } from '@/components/motion/reveal';
import { VendorPartRow } from '@/components/portal/vendor-part-row';

export const dynamic = 'force-dynamic';

/**
 * Part supplier milik supplier sendiri (F-02).
 *
 * Supplier memelihara atribut kemasan yang tercetak di kanban — back number,
 * rak, tipe box — karena merekalah yang tahu isinya. Qty per box, part, dan
 * status aktif tetap milik PPIC: angka itu menentukan konversi pcs→box dan
 * jumlah order (6.1). Setiap perubahan tercatat di audit dan dikabarkan ke
 * PPIC lewat email.
 */
export default async function PortalVendorPartPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  const user = await getSessionUser();
  if (user?.vendorId == null) redirect('/login');
  if (!user.permissions.includes('vendorPart.self')) redirect('/portal');

  const sp = await searchParams;
  const q = searchText(sp.q);
  const { data: rows, meta } = await listVendorPartsForVendor(user.vendorId, { q, page: pageNumber(sp.page), perPage: 25 });

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Part supplier' }]}
        title="Part supplier"
        description={`${meta.total} part yang Anda pasok — perbarui back number, rak, dan tipe box`}
      />

      <Reveal>
        <Card>
          <CardHeader
            icon={PackageSearch}
            title="Kemasan & lokasi"
            subtitle="Perubahan langsung berlaku untuk kanban yang dicetak berikutnya, dan PPIC diberi tahu"
          />
          <div className="px-6 pb-5">
            <LiveSearch placeholder="Cari part, back number, atau rak" width="sm:w-96" />
          </div>
          <Table>
            <thead>
              <tr>
                <Th>Part</Th>
                <Th align="right">Qty/kanban</Th>
                <Th>Back number</Th>
                <Th>Rak</Th>
                <Th>Tipe box</Th>
                <Th align="right">Aksi</Th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <EmptyState colSpan={6}>
                  {q ? `Tidak ada part yang cocok dengan “${q}”.`
                    : 'Belum ada part supplier aktif untuk akun Anda. Hubungi PPIC bila ada part yang seharusnya Anda pasok tetapi belum terdaftar.'}
                </EmptyState>
              ) : (
                rows.map((row) => <VendorPartRow key={row.id} row={row} />)
              )}
            </tbody>
          </Table>
          <Pagination meta={meta} />
        </Card>
      </Reveal>

      <p className="mt-5 text-[14px] text-ink-muted">
        Qty per kanban, daftar part, dan status aktif diatur PPIC — hubungi PPIC bila kemasan Anda
        berubah isinya, bukan hanya penandaannya.
      </p>
    </>
  );
}
