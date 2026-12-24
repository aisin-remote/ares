import { notFound, redirect } from 'next/navigation';
import { getReceiptDetail } from '@/lib/queries';
import { requirePermission, userPlantScope } from '@/lib/session';
import { ReceivingStation } from '@/components/scan/receiving-station';

export const dynamic = 'force-dynamic';

/**
 * Layar stasiun receiving — memenuhi layar, tanpa menu (PRD §10.4).
 *
 * Berada di route group (station) yang punya layout sendiri, sehingga sidebar
 * tidak ikut dirender. Alamatnya tetap /receiving/<id>: route group tidak
 * memengaruhi URL. Sesi yang sudah ditutup diarahkan ke ringkasannya — layar
 * scan tanpa sesi terbuka hanya akan menolak semua tembakan.
 */
export default async function ReceivingStationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // Izin dicek di sini juga: halaman dirender paralel dengan layout.
  const user = await requirePermission('receipt.read');
  const session = await getReceiptDetail(id, userPlantScope(user));
  if (!session) notFound();
  if (session.status !== 'OPEN') redirect(`/receiving/${session.publicId}/ringkasan`);

  return <ReceivingStation session={session} userName={user.name} npk={user.npk}
    canInputManual={user.permissions.includes('receipt.manual')}
    canScan={user.role === 'warehouse' && user.permissions.includes('receipt.scan')}
    canClose={user.permissions.includes('receipt.close')} />;
}
