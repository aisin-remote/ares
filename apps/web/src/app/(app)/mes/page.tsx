import { redirect } from 'next/navigation';
import { requirePermission } from '@/lib/session';

/** Isi Sinkron MES pindah ke halaman Konsumsi (2026-12-21); alamat lama tetap diarahkan. */
export default async function MesPage() {
  await requirePermission('mes.read');
  redirect('/consumption');
}
