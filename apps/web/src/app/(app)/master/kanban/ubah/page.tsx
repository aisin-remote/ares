import Link from 'next/link';
import { notFound, unstable_rethrow } from 'next/navigation';
import { ArrowLeft, QrCode } from 'lucide-react';
import { saveSapKanbanSchema, type SapKanbanMasterRow } from '@ares/contracts';
import { apiFetch, ApiRequestError } from '@/lib/api';
import { requirePermission } from '@/lib/session';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardDivider, CardHeader } from '@/components/ui/card';
import { SapKanbanForm } from '@/components/master/sap-kanban-form';

export const dynamic = 'force-dynamic';

export default async function EditKanbanPage({ searchParams }: {
  searchParams: Promise<{ supplierId?: string; material?: string; kanbanId?: string; q?: string; page?: string }>;
}) {
  await requirePermission('sap.kanban.write');
  const sp = await searchParams;
  const identity = saveSapKanbanSchema.pick({ supplierId: true, material: true, kanbanId: true }).safeParse({
    supplierId: sp.supplierId, material: sp.material,
    kanbanId: sp.kanbanId === undefined ? null : Number(sp.kanbanId),
  });
  if (!identity.success) notFound();
  const listParams = new URLSearchParams({ q: sp.q?.trim().slice(0, 100) ?? '', page: String(Math.max(1, Math.floor(Number(sp.page)) || 1)) });
  const backHref = `/master/kanban?${listParams}`;
  const params = new URLSearchParams({ supplierId: identity.data.supplierId, material: identity.data.material });
  if (identity.data.kanbanId !== null) params.set('kanbanId', String(identity.data.kanbanId));
  let row: SapKanbanMasterRow | null = null;
  let error: string | null = null;
  try {
    row = await apiFetch<SapKanbanMasterRow>(`/sap/kanban/detail?${params}`);
  } catch (err) {
    unstable_rethrow(err);
    if (err instanceof ApiRequestError && err.status === 404) notFound();
    error = err instanceof ApiRequestError ? err.message : 'Data kanban belum dapat dibaca. Muat ulang halaman untuk mencoba kembali.';
  }

  return <>
    <PageHeader crumbs={[{ label: 'Master Data' }, { label: 'Create Kanban', href: backHref }, { label: 'Ubah' }]}
      title="Ubah master kanban" description={row ? `${row.supplierName ?? row.supplierId} · ${row.partNo}` : 'Data master dari staging SAP'}
      actions={<Link href={backHref} className="inline-flex h-11 items-center gap-2 rounded-full border border-line px-5 text-sm font-semibold hover:bg-surface"><ArrowLeft aria-hidden className="size-4" />Kembali ke daftar</Link>} />
    {error ? <Card className="p-6"><p role="alert" className="text-sm text-ng">{error}</p></Card>
      : row && <Card>
        <CardHeader icon={QrCode} title="Pengaturan kanban" subtitle={row.kanbanId === null ? 'Isi qty untuk membuat master kanban di staging SAP.' : `Kanban #${row.kanbanId} · data dari staging SAP`} />
        <CardDivider />
        {row.blockedReason ? <p role="alert" className="p-6 text-sm text-warn">{row.blockedReason}</p>
          : <SapKanbanForm key={`${row.supplierId}/${row.material}/${row.kanbanId ?? 'new'}`} row={row} backHref={backHref} />}
      </Card>}
  </>;
}
