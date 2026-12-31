import { getEntityDef } from '@ares/contracts';
import { HolidayCalendar } from '@/components/master/holiday-calendar';
import { MasterEntityPage } from '@/components/master/master-entity-page';
import { listMaster } from '@/lib/queries';
import { requirePermission } from '@/lib/session';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: { searchParams: Promise<{ page?: string; q?: string }> }) {
  await requirePermission('setting.write');
  // Semua tanggal (±25 per tahun), untuk kalender dan penanda "sudah tersimpan" di pratinjau PDF.
  const { data } = await listMaster('holidays', { page: 1, perPage: 1000 });
  const saved = data.map((row) => ({ id: row.id, date: String(row.date), name: String(row.name), isActive: Boolean(row.isActive) }));
  return <MasterEntityPage rawEntity="holidays" searchParams={searchParams} view={{
    section: 'Setting', title: 'Kalender Libur',
    description: 'Tanggal libur yang dipakai untuk menghitung cutoff dan tanggal kirim',
    layout: (table, search) => <HolidayCalendar def={getEntityDef('holidays')} saved={saved} table={table} search={search}
      today={new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' })} />,
  }} />;
}
