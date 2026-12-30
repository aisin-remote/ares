import { canPrintBeforeShipment, getReadDb } from '@ares/db';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  Building2,
  CalendarClock,
  ClipboardList,
  FileText,
  Layers,
  Loader2,
  Truck,
  Share2,
} from 'lucide-react';
import { canTransition, matchesSearch, orderSheetDisplayNo, pageNumber, paginate, searchText } from '@ares/domain';
import { getPicklistDetail, getOrderSapDelivery } from '@/lib/queries';
import { SapDeliveryStatus } from '@/components/sap/delivery-status';
import { getOrderEmails, getOrderHistory } from '@/lib/order-history';
import { OrderActivityCard } from '@/components/picklist/order-activity';
import { OrderEmailStatus } from '@/components/picklist/order-email-status';
import { requirePermission, userPlantScope } from '@/lib/session';
import { LiveSearch } from '@/components/ui/live-search';
import { Pagination } from '@/components/ui/pagination';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardHeader, CardDivider } from '@/components/ui/card';
import { InfoRow, InfoRowPair } from '@/components/ui/info-row';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';
import { Reveal } from '@/components/motion/reveal';
import { CancelPicklist } from '@/components/picklist/cancel-picklist';
import { OverrideShipment } from '@/components/picklist/override-shipment';
import { IssueRecovery } from '@/components/picklist/issue-recovery';
import { CreateClaim, ReceiveClaim } from '@/components/picklist/claim-order';
import { OrderStatusStepper } from '@/components/picklist/order-status-stepper';
import { UnduhDokumen } from '@/components/portal/unduh-dokumen';
import {
  LINE_STATUS_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
  jam,
  penandaKedatangan,
  tanggal,
  waktu,
} from '@/components/picklist/status';
import { cn } from '@/components/ui/cn';

export const dynamic = 'force-dynamic';

/** Detail satu picklist beserta line dan jumlah kanbannya (F-21, F-22). */
export default async function PicklistDetailPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const { id } = await params;
  const sesi = await requirePermission('picklist.read');
  const plantId = userPlantScope(sesi);
  const picklist = await getPicklistDetail(sesi.vendorId ?? null, id, plantId);
  if (!picklist) notFound();
  const [activity, emails, sapDelivery] = await Promise.all([
    getOrderHistory(picklist.publicId, plantId, sesi.vendorId ?? null),
    sesi.vendorId === null ? getOrderEmails(picklist.publicId, plantId) : Promise.resolve([]),
    picklist.type === 'CLAIM' ? Promise.resolve(null) : getOrderSapDelivery(picklist.id, plantId,
      picklist.status === 'CANCELLED' ? 'ORDER_CANCEL' : 'ORDER'),
  ]);

  const sp = await searchParams;
  const q = searchText(sp.q);
  const { data: lines, meta } = paginate(picklist.lines.filter((l) =>
    matchesSearch(q, l.partNo, l.partName, l.backNo, l.rack, l.sapPoNo)), pageNumber(sp.page));
  const totalKanban = picklist.lines.reduce((n, l) => n + l.kanbanCount, 0);
  const orderNo = orderSheetDisplayNo(picklist.picklistNo, picklist.revision);
  const earlyPrint = await canPrintBeforeShipment(getReadDb());
  const showKanban = picklist.lines.some(l => l.usesKanban && l.kanbanCount > 0 &&
    (picklist.shippedAt ? (l.boxShipped ?? 0) > 0 : earlyPrint));
  const penanda = penandaKedatangan(picklist.deliveryDate, picklist.arrivalTime, picklist.status);
  // Boleh dibatalkan atau tidak ditentukan tabel transisi di domain (6.6.3),
  // bukan daftar status yang ditulis ulang di layar.
  const bisaBatal = canTransition('picklist', picklist.status, 'CANCELLED');

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Order Sheet', href: '/picklist' }, { label: orderNo }]}
        title={orderNo}
        description={`${picklist.vendorName} — kirim ${tanggal(picklist.deliveryDate)} jam ${jam(picklist.arrivalTime)}${penanda ? ` · ${penanda.label}` : ''}`}
        actions={
          (earlyPrint || picklist.shippedAt) && picklist.pdfReadyAt && picklist.status !== 'CANCELLED' ? (
            <UnduhDokumen
              kanban={showKanban}
              picklistId={picklist.publicId}
              siap
              deliverySheet={picklist.shippedAt !== null}
            />
          ) : (
            <span className="inline-flex h-11 items-center gap-2 rounded-full border border-line px-5 text-[14px] font-semibold text-ink-muted">
              {picklist.status === 'CANCELLED' ? (
                'Order dibatalkan — dokumen tidak bisa dicetak'
              ) : !earlyPrint && !picklist.shippedAt ? (
                'Dokumen tersedia setelah supplier mengonfirmasi pengiriman'
              ) : (
                <>
                  <Loader2 className="size-4 animate-spin" strokeWidth={2} aria-hidden />
                  PDF sedang dibuat…
                </>
              )}
            </span>
          )
        }
      />

      <Reveal className="mb-5">
        <OrderStatusStepper earlyPrint={earlyPrint} status={picklist.status} />
      </Reveal>

      <Reveal>
        <Card>
          <CardHeader
            icon={ClipboardList}
            title="Keterangan order"
            subtitle={
              <span
                className={cn(
                  'inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-1 text-[12px] font-semibold',
                  STATUS_TONE[picklist.status] ?? 'border-line',
                )}
              >
                {STATUS_LABEL[picklist.status] ?? picklist.status}
              </span>
            }
            actions={bisaBatal ? <CancelPicklist id={picklist.publicId} /> : null}
          />
          <CardDivider />
          <InfoRowPair>
            <InfoRow icon={Building2} label="Supplier">
              {picklist.vendorName}
              <span className="tabular text-ink-muted">({picklist.sapVendorNo})</span>
            </InfoRow>
            <InfoRow icon={CalendarClock} label="Kedatangan">
              {tanggal(picklist.deliveryDate)} jam {jam(picklist.arrivalTime)} · cycle{' '}
              {picklist.cycle}
            </InfoRow>
            <InfoRow icon={Layers} label="Isi">
              {picklist.lines.length} line · {totalKanban} kanban ·{' '}
              {picklist.type === 'CLAIM'
                ? 'order claim'
                : picklist.type === 'MANUAL'
                  ? 'order manual'
                  : 'dari cutoff'}
              {picklist.revision > 0 ? ` · revisi ${picklist.revision}` : ''}
            </InfoRow>
            <InfoRow icon={Truck} label="Pengiriman supplier">
              {picklist.shippedAt
                ? `${waktu(picklist.shippedAt)}${picklist.vehicleNo ? ` · ${picklist.vehicleNo}` : ''}`
                : 'Belum dikonfirmasi'}
            </InfoRow>
            <InfoRow icon={FileText} label="Dibuat">
              {waktu(picklist.createdAt)}
              {picklist.downloadedAt ? ` · diunduh ${waktu(picklist.downloadedAt)}` : ''}
            </InfoRow>
            {picklist.type !== 'CLAIM' ? <InfoRow icon={Share2} label={picklist.status === 'CANCELLED' ? 'Pengiriman pembatalan ke SAP' : 'Pengiriman Order Sheet ke SAP'}>
              <SapDeliveryStatus record={sapDelivery} />
            </InfoRow> : null}
            {picklist.note ? (
              <InfoRow icon={FileText} label="Catatan">
                {picklist.note}
              </InfoRow>
            ) : null}
          </InfoRowPair>
        </Card>
      </Reveal>

      {picklist.recoveryReceiptId && sesi.vendorId === null ? (
        <Reveal>
          <IssueRecovery
            orderNo={orderNo}
            supplier={picklist.vendorName}
            receiptId={picklist.recoveryReceiptId}
            reference={picklist.publicId}
            reason={picklist.recoveryError ?? ''}
            canIssue={sesi.permissions.includes('picklist.issue')}
          />
        </Reveal>
      ) : null}

      {picklist.status === 'SHIPPED' &&
      picklist.receiptCount === 0 &&
      (sesi?.role === 'ppic' || sesi?.role === 'admin') ? (
        <Reveal>
          <OverrideShipment id={picklist.publicId} lines={picklist.lines} />
        </Reveal>
      ) : null}

      {/* Claim hanya untuk order reguler yang barangnya sudah diterima. */}
      {picklist.type !== 'CLAIM' &&
      ['PARTIAL', 'COMPLETE', 'RECOVERED'].includes(picklist.status) &&
      sesi.vendorId === null &&
      sesi.permissions.includes('picklist.claim') ? (
        <Reveal>
          <CreateClaim reference={picklist.publicId} lines={picklist.lines} />
        </Reveal>
      ) : null}

      {/* Barang pengganti claim dicatat di sini — tidak lewat stasiun scan. */}
      {picklist.type === 'CLAIM' &&
      picklist.status !== 'CANCELLED' &&
      sesi.vendorId === null &&
      sesi.permissions.includes('receipt.close') ? (
        <Reveal>
          <ReceiveClaim
            picklistId={picklist.id}
            reference={picklist.publicId}
            lines={picklist.lines}
          />
        </Reveal>
      ) : null}

      <Reveal className="mt-5">
        <Card>
          <CardHeader
            icon={Layers}
            title="Line order"
            subtitle={`${picklist.lines.length} part`}
          />
          <div className="px-6 pb-5"><LiveSearch placeholder="Cari part, back number, rak, atau PO" width="sm:w-96" /></div>
          <Table scroll>
            <thead>
              <tr>
                <Th sticky="left">Part</Th>
                <Th>Back no</Th>
                <Th>Rak</Th>
                <Th>PO item</Th>
                <Th align="right">Qty order</Th>
                <Th align="right">Kirim</Th>
                <Th align="right">Terima</Th>
                <Th align="right">Qty total</Th>
                <Th align="right">Kanban</Th>
                <Th sticky="right">Status</Th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 ? (
                <EmptyState colSpan={10}>
                  {q ? `Tidak ada part yang cocok dengan “${q}”.` : 'Order Sheet ini tidak punya line — seharusnya tidak mungkin terjadi.'}
                </EmptyState>
              ) : (
                lines.map((l) => (
                  <Tr key={l.id}>
                    <Td strong sticky="left" className="whitespace-nowrap">
                      <span className="tabular">{l.partNo}</span>
                      <span className="ml-2 font-normal text-ink-muted">{l.partName}</span>
                    </Td>
                    <Td className="tabular">{l.backNo}</Td>
                    <Td className="tabular">{l.rack ?? '—'}</Td>
                    <Td className="tabular whitespace-nowrap">
                      {l.sapPoNo}
                      <span className="text-ink-muted"> / {l.sapPoItem}</span>
                    </Td>
                    <Td align="right" className="tabular">
                      {l.boxOrdered} {l.usesKanban ? 'kanban' : l.uom}
                    </Td>
                    <Td align="right" className="tabular">
                      {l.boxShipped ?? '—'} {l.usesKanban ? 'kanban' : l.uom}
                    </Td>
                    <Td align="right" className="tabular">
                      {l.usesKanban ? l.boxReceived : l.qtyReceived} {l.usesKanban ? 'kanban' : l.uom}
                    </Td>
                    <Td align="right" className="tabular">
                      {l.pcs} {l.uom}
                    </Td>
                    <Td align="right" className="tabular">
                      {l.kanbanCount}
                    </Td>
                    <Td sticky="right">{LINE_STATUS_LABEL[l.status] ?? l.status}</Td>
                  </Tr>
                ))
              )}
            </tbody>
          </Table>
          <Pagination meta={meta} />
        </Card>
      </Reveal>

      <div className="mt-5 grid items-start gap-5 xl:grid-cols-2 a-rise">
        <OrderActivityCard events={activity} />
        {sesi.vendorId === null ? (
          <OrderEmailStatus reference={picklist.publicId} orderStatus={picklist.status}
            deliveries={emails} canResend={sesi.permissions.includes('picklist.issue')} />
        ) : null}
      </div>

      <p className="mt-5 text-[14px] text-ink-muted">
        <Link href="/picklist" className="font-semibold text-ink hover:underline">
          Kembali ke daftar
        </Link>
        {picklist.status === 'CANCELLED'
          ? ' · Order dibatalkan, PDF tidak bisa dicetak lagi.'
          : picklist.pdfReadyAt
            ? ` · PDF dibuat ${waktu(picklist.pdfReadyAt)}.`
            : ' · PDF sedang disiapkan, muat ulang halaman sebentar lagi.'}
      </p>
    </>
  );
}
