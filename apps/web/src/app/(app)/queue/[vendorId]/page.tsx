import { notFound } from 'next/navigation';
import Link from 'next/link';
import { ArrowRight, CalendarClock } from 'lucide-react';
import { matchesSearch, pageNumber, paginate, pcsToBoxes, searchText } from '@ares/domain';
import { getOpenOrderQueueVendorDetail } from '@/lib/queries';
import { requirePermission, userPlantScope } from '@/lib/session';
import { LiveSearch } from '@/components/ui/live-search';
import { Pagination } from '@/components/ui/pagination';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardHeader } from '@/components/ui/card';
import { EmptyState, Table, Td, Th, Tr } from '@/components/ui/table';
import { Reveal } from '@/components/motion/reveal';
import { CutoffIndicator } from '@/components/picklist/schedule-indicator';
import { hariCutoff } from '@/components/picklist/status';

export const dynamic = 'force-dynamic';

export default async function QueueVendorDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ vendorId: string }>;
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const user = await requirePermission('queue.write');
  const plantId = userPlantScope(user);
  const vendorId = Number((await params).vendorId);
  if (!Number.isInteger(vendorId) || vendorId <= 0) notFound();

  const detail = await getOpenOrderQueueVendorDetail(vendorId, plantId);
  if (!detail) notFound();

  const now = new Date();
  const rounding = detail.cutoffs[0]?.rounding ?? 'FLOOR';
  const plannedRows = detail.rows.map((row) => {
    const plan = row.qtyPerBox > 0 ? pcsToBoxes(row.pcs + row.carryOverPcs, row.qtyPerBox, rounding) : { boxes: 0, carryOverPcs: row.pcs + row.carryOverPcs };
    return {
      ...row,
      plannedKanban: plan.boxes,
      remainingKanban: row.qtyPerBox > 0 ? plan.carryOverPcs / row.qtyPerBox : 0,
    };
  });
  const sp = await searchParams;
  const q = searchText(sp.q);
  const { data: visibleRows, meta } = paginate(
    plannedRows.filter((row) => matchesSearch(q, row.partNo, row.partName, row.backNo, row.blockedReason)), pageNumber(sp.page));
  const groups = new Map<string, { cutoffAt: Date; rows: typeof plannedRows }>();
  for (const row of visibleRows) {
    const key = row.cutoffAt.toISOString();
    const group = groups.get(key) ?? { cutoffAt: row.cutoffAt, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }

  return (
    <>
      <PageHeader
        crumbs={[
          { label: 'Antrean Order', href: '/queue' },
          { label: detail.name },
        ]}
        title={detail.name}
        description={`${detail.rows.length} item OPEN${detail.sapVendorNo ? ` · supplier ${detail.sapVendorNo}` : ''}`}
      />

      {detail.rows.length > 0 ? (
        <div className="mb-5"><LiveSearch placeholder="Cari part atau back number" /></div>
      ) : null}

      {groups.size === 0 ? (
        <Reveal>
          <Card>
            <Table>
              <tbody>
                <EmptyState colSpan={1}>
                  {q ? `Tidak ada item yang cocok dengan “${q}”.`
                    : 'Tidak ada antrean OPEN untuk supplier ini. Order yang selesai diproses dapat dilihat di menu Order Sheet.'}
                </EmptyState>
              </tbody>
            </Table>
          </Card>
        </Reveal>
      ) : (
        <div className="space-y-5">
          {[...groups.values()].map((group) => {
            const due = group.cutoffAt.getTime() <= now.getTime();
            const orderHref = `/queue/${vendorId}/order?cutoff=${encodeURIComponent(group.cutoffAt.toISOString())}`;
            return (
              <Reveal key={group.cutoffAt.toISOString()}>
                <Card>
                  <CardHeader
                    icon={CalendarClock}
                    title={`Cutoff ${hariCutoff(group.cutoffAt)}`}
                    subtitle={
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {/* Jumlah seluruh cutoff, bukan yang tampil: Order Sheet dibuat untuk semuanya. */}
                        <span>{plannedRows.filter((row) => row.cutoffAt.getTime() === group.cutoffAt.getTime()).length} item</span>
                        <CutoffIndicator at={group.cutoffAt} now={now} />
                      </div>
                    }
                    actions={
                      // Satu cutoff = satu Order Sheet untuk semua part (6.1.5), jadi tombolnya per kartu.
                      <Link
                        href={orderHref}
                        className="inline-flex h-10 items-center gap-2 whitespace-nowrap rounded-full bg-accent px-5 text-[14px] font-semibold text-white transition-colors hover:bg-accent-soft"
                      >
                        {due ? 'Buat Order Sheet' : 'Siapkan order'}
                        <ArrowRight className="size-4" aria-hidden />
                      </Link>
                    }
                  />
                  <Table>
                    <thead>
                      <tr>
                        <Th>Part</Th>
                        <Th>Back no</Th>
                        <Th align="right">Qty order</Th>
                        <Th align="right">Standar</Th>
                        <Th>Perbandingan</Th>
                        <Th align="right">Sisa</Th>
                        <Th>Status</Th>
                      </tr>
                    </thead>
                    <tbody>
                      {group.rows.map((row) => (
                        <Tr key={row.id}>
                          <Td strong>
                            {row.partNo}
                            <span className="ml-2 font-normal text-ink-muted">{row.partName}</span>
                          </Td>
                          <Td>{row.backNo}</Td>
                          <Td align="right" className="tabular">
                            <span className="font-bold text-ink">{row.qtyPerBox > 0 ? row.plannedKanban : row.pcs + row.carryOverPcs} {row.usesKanban && row.qtyPerBox > 0 ? 'kanban' : row.uom}</span>
                            <span className="mt-0.5 block text-[11px] text-ink-muted">
                              {row.qtyPerBox < 1 ? 'Master kanban belum lengkap' : row.usesKanban ? `${row.qtyPerBox} ${row.uom}/kanban` : 'Tanpa kanban'}
                            </span>
                          </Td>
                          <Td align="right" className="tabular">
                            {row.standardKanban == null ? '—' : `${row.standardKanban} ${row.usesKanban ? 'kanban' : row.uom}`}
                          </Td>
                          <Td>
                            {row.standardKanban == null ? (
                              <Link
                                href="/master/orderStandards"
                                className="text-[12px] font-semibold text-warn hover:underline"
                              >
                                Standar belum diatur
                              </Link>
                            ) : row.plannedKanban === row.standardKanban ? (
                              <span className="rounded-full border border-ok/30 bg-ok/10 px-2.5 py-1 text-[11px] font-semibold text-ok">
                                Sesuai standar
                              </span>
                            ) : (
                              <span className="rounded-full border border-warn/30 bg-warn/10 px-2.5 py-1 text-[11px] font-semibold text-warn">
                                {row.plannedKanban > row.standardKanban ? '+' : ''}
                                {row.plannedKanban - row.standardKanban} {row.usesKanban ? 'kanban' : row.uom}
                              </span>
                            )}
                          </Td>
                          <Td align="right" className="tabular">
                            {row.remainingKanban.toLocaleString('id-ID', { maximumFractionDigits: 2 })} {row.usesKanban ? 'kanban' : row.uom}
                          </Td>
                          <Td>
                            {row.blockedReason ? (
                              <div className="max-w-72">
                                <span className="font-semibold text-ng">Perlu diperiksa</span>
                                <p className="mt-1 text-[12px] leading-4 text-ink-muted">
                                  {row.blockedReason}
                                </p>
                              </div>
                            ) : (
                              <span className="font-semibold text-ok">
                                {due ? 'Siap diproses' : 'Menunggu cutoff'}
                              </span>
                            )}
                          </Td>
                        </Tr>
                      ))}
                    </tbody>
                  </Table>
                </Card>
              </Reveal>
            );
          })}
          <Card><Pagination meta={meta} /></Card>
        </div>
      )}
    </>
  );
}
