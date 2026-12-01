import { MasterEntityPage } from '@/components/master/master-entity-page';
import { requirePermission } from '@/lib/session';
import Link from 'next/link';

export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: { searchParams: Promise<{ page?: string; q?: string }> }) {
  await requirePermission('setting.write');
  return <MasterEntityPage rawEntity="vendorCutoffs" searchParams={searchParams} view={{
    path: '/settings/policy', section: 'Setting', title: 'Kebijakan Pembulatan',
    description: 'Aturan pembulatan box per jadwal cutoff. Kekurangan kirim otomatis menjadi Order Sheet recovery.',
    listFields: ['vendorId', 'rounding', 'isActive'],
    formFields: ['vendorId', 'rounding', 'isActive'], allowCreate: false,
    intro: <p className="mb-5 text-sm text-ink-muted">Kebijakan berlaku per jadwal cutoff. <Link href="/settings/cutoff" className="font-semibold text-ink underline">Kelola atau tambahkan jadwal cutoff supplier</Link>.</p>,
  }} />;
}
