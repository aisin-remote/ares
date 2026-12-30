import Link from 'next/link';
import { unstable_rethrow } from 'next/navigation';
import { QrCode } from 'lucide-react';
import { pageNumber, searchText } from '@ares/domain';
import type { SapKanbanMasterList } from '@ares/contracts';
import { apiFetch, ApiRequestError } from '@/lib/api';
import { requirePermission } from '@/lib/session';
import { LiveSearch } from '@/components/ui/live-search';
import { Pagination } from '@/components/ui/pagination';
import { PageHeader } from '@/components/ui/page-header';
import { Card } from '@/components/ui/card';
import { SapKanbanTable } from '@/components/master/sap-kanban-table';

export const dynamic = 'force-dynamic';

export default async function KanbanMasterPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  await requirePermission('sap.kanban.write');
  const sp = await searchParams;
  const query = searchText(sp.q);
  const requestedPage = pageNumber(sp.page);
  let result: SapKanbanMasterList | null = null;
  let error: string | null = null;
  try {
    result = await apiFetch<SapKanbanMasterList>(`/sap/kanban?${new URLSearchParams({ q: query, page: String(requestedPage) })}`);
  } catch (err) {
    unstable_rethrow(err);
    error = err instanceof ApiRequestError ? err.message : 'Master kanban belum dapat dibaca. Periksa koneksi API.';
  }

  return (
    <>
      <PageHeader crumbs={[{ label: 'Master Data' }, { label: 'Kanban' }]}
        title="Kanban" description="Atur qty per kanban, back number, rak, dan kemasan. Data supplier dan part berasal dari staging SAP."
        actions={<LiveSearch placeholder="Cari supplier, part, atau back no" />} />
      {error ? <Card className="space-y-3 p-6">
        <p role="alert" className="text-sm text-ng">{error}</p>
        <Link href={`/master/kanban?${new URLSearchParams({ q: query, page: String(requestedPage) })}`} className="inline-flex h-11 items-center rounded-full border border-line px-4 text-sm font-semibold">Coba lagi</Link>
      </Card> : result && <Card>
        <div className="flex items-center gap-3 border-b border-line px-5 py-4">
          <QrCode aria-hidden className="size-5 text-ink-muted" />
          <h2 className="font-semibold">{result.total.toLocaleString('id-ID')} data kanban supplier</h2>
        </div>
        <SapKanbanTable rows={result.rows} query={query} page={result.page} />
        <Pagination meta={{ ...result, perPage: 50 }} />
      </Card>}
    </>
  );
}
