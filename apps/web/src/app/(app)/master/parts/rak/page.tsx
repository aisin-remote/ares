import Link from 'next/link';
import { notFound } from 'next/navigation';
import { QrCode } from 'lucide-react';
import type { SapKanbanMasterList } from '@ares/contracts';
import { apiFetch } from '@/lib/api';
import { requirePermission } from '@/lib/session';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardHeader, CardDivider } from '@/components/ui/card';
import { SapKanbanForm } from '@/components/master/sap-kanban-form';

export const dynamic = 'force-dynamic';

export default async function PartRackPage({ searchParams }: { searchParams: Promise<{ material?: string; kanban?: string; page?: string }> }) {
  await requirePermission('sap.kanban.write');
  const sp = await searchParams;
  if (!sp.material || sp.material.length > 18) notFound();
  const page = Math.max(1, Math.floor(Number(sp.page)) || 1);
  const result = await apiFetch<SapKanbanMasterList>(`/sap/kanban?${new URLSearchParams({ material: sp.material, page: String(page) })}`);
  const row = result.rows.find(r => `${r.supplierId}/${r.kanbanId ?? 'new'}` === sp.kanban) ?? result.rows[0];
  const href = (target: number, kanban?: string) => `/master/parts/rak?${new URLSearchParams({ material: sp.material!, page: String(target), ...(kanban ? { kanban } : {}) })}`;
  return <>
    <PageHeader title="Ubah rak part" description={row ? `${row.partNo} · ${row.partName}` : sp.material}
      crumbs={[{ label: 'Master Data' }, { label: 'Part', href: '/master/parts' }, { label: 'Ubah rak' }]}
      actions={<Link href="/master/parts" className="rounded-full border border-line px-5 py-3 text-sm">Kembali ke Part</Link>} />
    <p className="mb-4 text-sm text-ink-muted">Rak dan kemasan disimpan di staging per supplier–kanban. Pilih kanban yang ingin diubah.</p>
    <nav className="mb-5 flex flex-wrap gap-2" aria-label="Pilih supplier dan kanban">
      {result.rows.map(r => <Link key={`${r.supplierId}/${r.kanbanId}`} href={href(page, `${r.supplierId}/${r.kanbanId ?? 'new'}`)}
        className={`rounded-full border px-4 py-2 text-sm ${r === row ? 'border-ink text-ink' : 'border-line text-ink-muted'}`}>
        {r.supplierName ?? r.supplierId} · {r.kanbanId === null ? 'Kanban baru' : `Kanban #${r.kanbanId}`}
      </Link>)}
      {result.page > 1 && <Link href={href(result.page - 1)} className="px-4 py-2 text-sm underline">Sebelumnya</Link>}
      {result.page < result.totalPages && <Link href={href(result.page + 1)} className="px-4 py-2 text-sm underline">Berikutnya</Link>}
    </nav>
    {row ? <Card><CardHeader icon={QrCode} title={`Pengaturan ${row.supplierId}`} /><CardDivider />
      {row.blockedReason ? <p role="alert" className="p-6 text-warn">{row.blockedReason}</p>
        : <SapKanbanForm key={`${row.supplierId}/${row.kanbanId}`} row={row} backHref="/master/parts" />}
    </Card> : <Card className="p-6 text-sm text-ink-muted">Part ini belum memiliki pasangan supplier di staging. Lengkapi TM_VENDOR_PARTS terlebih dahulu.</Card>}
  </>;
}
