import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Boxes, Building2, History, Package, SlidersHorizontal } from 'lucide-react';
import { getStockLedger } from '@/lib/queries';
import { requirePermission } from '@/lib/session';
import { pageNumber, searchText } from '@ares/domain';
import { LiveSearch } from '@/components/ui/live-search';
import { Pagination } from '@/components/ui/pagination';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import { Card, CardHeader, CardDivider } from '@/components/ui/card';
import { InfoRow, InfoRowPair } from '@/components/ui/info-row';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';
import { Reveal, Stagger, StaggerItem } from '@/components/motion/reveal';
import { AdjustStockForm } from '@/components/stock/adjust-stock-form';
import { waktu } from '@/components/picklist/status';
import { cn } from '@/components/ui/cn';

export const dynamic = 'force-dynamic';

const TYPE_LABEL: Record<string, string> = {
  RECEIPT: 'Penerimaan',
  CONSUMPTION: 'Konsumsi',
  ADJUST: 'Penyesuaian',
};

/** Buku mutasi satu part (F-41) + penyesuaian manual (F-42). */
export default async function StockLedgerPage({ params, searchParams }: {
  params: Promise<{ partId: string }>;
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const { partId } = await params;
  const id = Number(partId);
  if (!Number.isInteger(id) || id <= 0) notFound();

  const user = await requirePermission('stock.read');
  if (user.plantId == null) notFound();
  const sp = await searchParams;
  const q = searchText(sp.q);
  const ledger = await getStockLedger(id, user.plantId, { q, page: pageNumber(sp.page), perPage: 25 });
  if (!ledger) notFound();
  // Tombolnya hanya untuk PPIC/Admin; haknya (`stock.adjust`) tetap diperiksa server.
  const bisaSesuaikan = user.permissions.includes('stock.adjust');

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Stok WH', href: '/stock' }, { label: ledger.part.partNo }]}
        title={ledger.part.partNo}
        description={ledger.part.name}
      />

      <Stagger className="mb-5 grid gap-5 sm:grid-cols-3">
        <StaggerItem>
          <StatCard label={`Saldo (${ledger.part.uom})`} value={ledger.pcs} icon={Boxes} />
        </StaggerItem>
        <StaggerItem>
          <StatCard
            label="Ekuivalen kanban"
            value={Math.floor(ledger.boxes ?? 0)}
            hint={
              ledger.qtyPerBox
                ? `${ledger.qtyPerBox} ${ledger.part.uom}/kanban`
                : 'belum ada part supplier'
            }
            icon={Package}
          />
        </StaggerItem>
        <StaggerItem>
          <StatCard label="Mutasi tercatat" value={ledger.mutationCount} icon={History} />
        </StaggerItem>
      </Stagger>

      <Reveal>
        <Card>
          <CardHeader
            icon={Building2}
            title="Supplier & kemasan"
            subtitle="Qty/kanban dari part supplier aktif; ekuivalen kanban memakai yang terkecil"
          />
          <CardDivider />
          {ledger.vendorParts.length === 0 ? (
            <p className="px-6 py-5 text-[14px] text-ink-muted">
              Part ini belum punya part supplier aktif.
            </p>
          ) : (
            <InfoRowPair>
              {ledger.vendorParts.map((v) => (
                <InfoRow key={`${v.vendorName}-${v.backNo}`} icon={Building2} label={v.vendorName}>
                  {v.qtyPerBox} {ledger.part.uom}/kanban · back no {v.backNo}
                </InfoRow>
              ))}
            </InfoRowPair>
          )}
        </Card>
      </Reveal>

      {bisaSesuaikan ? (
        <Reveal delayMs={60} className="mt-5">
          <Card>
            <CardHeader
              icon={SlidersHorizontal}
              title="Penyesuaian manual"
              subtitle="Koreksi = baris mutasi baru beralasan; saldo tidak pernah ditimpa"
            />
            <CardDivider />
            <AdjustStockForm partId={ledger.part.id} uom={ledger.part.uom} />
          </Card>
        </Reveal>
      ) : null}

      <Reveal delayMs={120} className="mt-5">
        <Card>
          <CardHeader
            icon={History}
            title="Buku mutasi"
            subtitle="Terbaru di atas"
          />
          <div className="px-6 pb-5">
            <LiveSearch placeholder="Cari receipt, alasan, sloc, atau nama" width="sm:w-96" />
          </div>
          <Table>
            <thead>
              <tr>
                <Th>Waktu</Th>
                <Th>Jenis</Th>
                <Th align="right">Selisih</Th>
                <Th>Sloc</Th>
                <Th>Rujukan / alasan</Th>
                <Th>Oleh</Th>
              </tr>
            </thead>
            <tbody>
              {ledger.mutations.length === 0 ? (
                <EmptyState colSpan={6}>{q ? `Tidak ada mutasi yang cocok dengan “${q}”.` : 'Belum ada mutasi untuk part ini.'}</EmptyState>
              ) : (
                ledger.mutations.map((m) => (
                  <Tr key={m.id}>
                    <Td className="tabular whitespace-nowrap">{waktu(m.occurredAt)}</Td>
                    <Td>{TYPE_LABEL[m.type] ?? m.type}</Td>
                    <Td
                      align="right"
                      className={cn('tabular font-bold', m.deltaPcs < 0 ? 'text-ng' : 'text-ok')}
                    >
                      {m.deltaPcs > 0 ? '+' : ''}
                      {m.deltaPcs.toLocaleString('id-ID')}
                    </Td>
                    <Td className="tabular">{m.sloc}</Td>
                    <Td>
                      {m.receiptPublicId ? (
                        <Link
                          href={`/receiving/${m.receiptPublicId}/ringkasan`}
                          className="tabular hover:underline"
                        >
                          {m.receiptNo}
                        </Link>
                      ) : (
                        (m.note ?? <span className="text-ink-muted">—</span>)
                      )}
                    </Td>
                    <Td>{m.userName ?? <span className="text-ink-muted">sistem</span>}</Td>
                  </Tr>
                ))
              )}
            </tbody>
          </Table>
          <Pagination meta={ledger.meta} />
        </Card>
      </Reveal>
    </>
  );
}
