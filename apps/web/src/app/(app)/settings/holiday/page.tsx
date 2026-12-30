import { HolidayPdfImport } from '@/components/master/holiday-pdf-import';
import { MasterEntityPage } from '@/components/master/master-entity-page';
import { listMaster } from '@/lib/queries';
import { requirePermission } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: { searchParams: Promise<{ page?: string; q?: string }> }) {
  await requirePermission('setting.write');
  // Semua tanggal (±25 per tahun), untuk menandai mana yang sudah tersimpan di pratinjau PDF.
  const { data } = await listMaster('holidays', { page: 1, perPage: 1000 });
  const saved = data.map((row) => ({ date: String(row.date), name: String(row.name), isActive: Boolean(row.isActive) }));
  return <MasterEntityPage rawEntity="holidays" searchParams={searchParams} view={{
    path: '/settings/holiday', section: 'Setting', title: 'Kalender Libur',
    description: 'Tanggal libur yang dipakai untuk menghitung cutoff dan tanggal kirim',
    intro: <HolidayPdfImport saved={saved} />,
  }} />;
}
