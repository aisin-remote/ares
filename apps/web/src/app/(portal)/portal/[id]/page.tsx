import { canPrintBeforeShipment, getReadDb } from '@ares/db';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { CalendarClock, ClipboardList, Download, FileText, Layers, Truck } from 'lucide-react';
import { orderSheetDisplayNo } from '@ares/domain';
import { getPicklistDetail, getPicklistNeighbors } from '@/lib/queries';
import { getOrderHistory } from '@/lib/order-history';
import { OrderActivityCard } from '@/components/picklist/order-activity';
import { getSessionUser } from '@/lib/session';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardHeader, CardDivider, CardBody } from '@/components/ui/card';
import { InfoRow, InfoRowPair } from '@/components/ui/info-row';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';
import { Reveal } from '@/components/motion/reveal';
import { UnduhDokumen } from '@/components/portal/unduh-dokumen';
import { ConfirmShipmentForm } from '@/components/portal/confirm-shipment-form';
import { OrderStatusStepper } from '@/components/picklist/order-status-stepper';
import { OrderNeighborNav } from '@/components/picklist/order-neighbor-nav';
import { LINE_STATUS_LABEL } from '@/components/picklist/status';
import {
  STATUS_LABEL,
  STATUS_TONE,
  jam,
  penandaKedatangan,
  tanggal,
  waktu,
} from '@/components/picklist/status';
import { cn } from '@/components/ui/cn';

export const dynamic = 'force-dynamic';

/**
 * Detail satu order di portal supplier.
 *
 * Bedanya dengan layar PPIC: tidak ada tombol batal, dan nomor picklist orang
 * lain tidak bisa dibuka — bukan karena tombolnya disembunyikan, melainkan
 * karena query-nya menyaring dengan vendorId sesi (aturan repo 9).
 */
export default async function PortalDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const sesi = await getSessionUser();
  if (sesi?.vendorId == null || sesi.plantId == null) redirect('/login');

  const { id } = await params;
  const picklist = await getPicklistDetail(sesi.vendorId, id, sesi.plantId);
  if (!picklist) notFound();
  const neighbors = await getPicklistNeighbors(sesi.vendorId, picklist.id, sesi.plantId);
  const activity = await getOrderHistory(picklist.publicId, sesi.plantId, sesi.vendorId);

  const orderNo = orderSheetDisplayNo(picklist.picklistNo, picklist.revision);
  const totalBox = picklist.lines.reduce((n, l) => n + (l.usesKanban ? (l.boxShipped ?? l.boxOrdered) : 0), 0);
  const earlyPrint = await canPrintBeforeShipment(getReadDb());
  const showKanban = picklist.lines.some(l => l.usesKanban && l.kanbanCount > 0 &&
    (picklist.shippedAt ? (l.boxShipped ?? 0) > 0 : earlyPrint));
  const penanda = penandaKedatangan(picklist.deliveryDate, picklist.arrivalTime, picklist.status);
  // F-29: form konfirmasi baru muncul setelah dokumen diunduh; 6.3.4: sesudah
  // SHIPPED angkanya beku di layar ini.
  const bisaKonfirmasi = picklist.status === 'DOWNLOADED';
  const sudahKirim = picklist.shippedAt !== null;
  const aksiUtama =
    picklist.status === 'CANCELLED' ? (
      <span className="inline-flex h-11 items-center rounded-full border border-line px-5 text-[14px] font-semibold text-ink-muted">
        Order dibatalkan pabrik
      </span>
    ) : picklist.status === 'ISSUED' ? (
      <UnduhDokumen
        kanban={showKanban}
        picklistId={picklist.publicId}
        siap={picklist.pdfReadyAt !== null}
      />
    ) : bisaKonfirmasi ? null : picklist.status === 'SHIPPED' ? (
      // F-30: lembar yang dibawa bersama barang dan discan gudang (F-34).
      <a
        href={`/api/picklist/${picklist.publicId}/delivery`}
        className="inline-flex h-11 items-center gap-2 rounded-full bg-accent px-5 text-[14px] font-semibold text-white transition-colors hover:bg-accent-soft"
      >
        <Truck className="size-[18px]" strokeWidth={2.2} aria-hidden />
        Unduh Delivery Sheet
      </a>
    ) : (
      <a
        href="#pengiriman"
        className="inline-flex h-11 items-center rounded-full border border-line bg-card px-5 text-[14px] font-semibold transition-colors hover:border-ink"
      >
        Lihat status order
      </a>
    );

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Order aktif', href: '/portal' }, { label: orderNo }]}
        title={orderNo}
        description={`Kirim ${tanggal(picklist.deliveryDate)} jam ${jam(picklist.arrivalTime)} · cycle ${picklist.cycle}${penanda ? ` · ${penanda.label}` : ''}`}
        actions={aksiUtama}
      />

      <OrderNeighborNav {...neighbors} basePath="/portal" />

      <Reveal className="mb-5">
        <OrderStatusStepper status={picklist.status} />
      </Reveal>

      {picklist.status !== 'CANCELLED' ? (
        <div id="dokumen" className="scroll-mt-5">
          <Reveal className="mb-5">
            <Card>
              <CardHeader
                icon={Download}
                title="Unduh dokumen"
                subtitle={
                  sudahKirim
                    ? showKanban ? 'Cetak ' + totalBox + ' kanban sesuai jumlah box yang dikirim.' : 'Bawa Delivery Sheet bersama barang.'
                    : !earlyPrint && totalBox > 0 ? 'Kanban tersedia setelah konfirmasi kirim sesuai jumlah box yang dikirim.' : 'Unduh dokumen untuk order ini.'
                }
              />
              <CardDivider />
              <CardBody>
                <UnduhDokumen
                  kanban={showKanban}
                  picklistId={picklist.publicId}
                  siap={picklist.pdfReadyAt !== null}
                  deliverySheet={sudahKirim}
                />
              </CardBody>
            </Card>
          </Reveal>
        </div>
      ) : null}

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
          />
          <CardDivider />
          <InfoRowPair>
            <InfoRow icon={CalendarClock} label="Harus tiba">
              {tanggal(picklist.deliveryDate)} jam {jam(picklist.arrivalTime)} · cycle{' '}
              {picklist.cycle}
            </InfoRow>
            <InfoRow icon={Layers} label="Muatan">
              {picklist.lines.length} part · {totalBox} box {sudahKirim ? 'dikirim' : 'dipesan'}
            </InfoRow>
            <InfoRow icon={FileText} label="Diunduh">
              {picklist.downloadedAt ? waktu(picklist.downloadedAt) : 'Belum pernah diunduh'}
            </InfoRow>
            <InfoRow icon={Truck} label="Konfirmasi kirim">
              {picklist.shippedAt
                ? `${waktu(picklist.shippedAt)}${picklist.vehicleNo ? ` · ${picklist.vehicleNo}` : ''}${picklist.eta ? ` · ETA ${waktu(picklist.eta)}` : ''}`
                : 'Belum dikonfirmasi'}
            </InfoRow>
            {picklist.note ? (
              <InfoRow icon={FileText} label="Catatan dari PPIC">
                {picklist.note}
              </InfoRow>
            ) : null}
          </InfoRowPair>
        </Card>
      </Reveal>

      <div id={bisaKonfirmasi ? 'konfirmasi-kirim' : 'pengiriman'} className="scroll-mt-5">
        <Reveal className="mt-5">
          <Card>
            <CardHeader
              icon={bisaKonfirmasi ? Truck : Layers}
              title={bisaKonfirmasi ? 'Konfirmasi kirim' : 'Yang dikirim'}
              subtitle={
                bisaKonfirmasi
                  ? 'Isi box yang benar-benar naik truk per part, ETA, dan nomor kendaraan'
                  : sudahKirim
                    ? 'Jumlah kirim sudah dikonfirmasi dan tidak bisa diubah dari portal; perubahan lewat PPIC'
                    : picklist.status === 'ISSUED'
                      ? 'Unduh Order Sheet untuk membuka form konfirmasi kirim.'
                      : 'Satu kanban per box — tempelkan kartunya pada box yang sesuai'
              }
            />
            {bisaKonfirmasi ? (
              <ConfirmShipmentForm
                orderNo={orderNo}
                earlyPrint={earlyPrint}
                picklistId={picklist.publicId}
                lines={picklist.lines.map((l) => ({
                  id: l.id,
                  partNo: l.partNo,
                  partName: l.partName,
                  backNo: l.backNo,
                  boxOrdered: l.boxOrdered,
                  qtyPerBox: l.qtyPerBox,
                  usesKanban: l.usesKanban,
                  uom: l.uom,
                }))}
                defaultEta={`${picklist.deliveryDate}T${jam(picklist.arrivalTime)}`}
              />
            ) : (
              <Table scroll>
                <thead>
                  <tr>
                    <Th sticky="left">Part</Th>
                    <Th>Back no</Th>
                    <Th align="right">Qty/box</Th>
                    <Th align="right">Diorder</Th>
                    <Th align="right">Dikirim</Th>
                    <Th align="right">Qty aktual</Th>
                    <Th sticky="right">Status</Th>
                  </tr>
                </thead>
                <tbody>
                  {picklist.lines.length === 0 ? (
                    <EmptyState colSpan={7}>
                      Order ini tidak punya baris. Hubungi PPIC — seharusnya tidak mungkin terjadi.
                    </EmptyState>
                  ) : (
                    picklist.lines.map((l) => (
                      <Tr key={l.id}>
                        <Td strong sticky="left" className="whitespace-nowrap">
                          <span className="tabular">{l.partNo}</span>
                          <span className="ml-2 font-normal text-ink-muted">{l.partName}</span>
                        </Td>
                        <Td className="tabular">{l.backNo}</Td>
                        <Td align="right" className="tabular">
                          {l.usesKanban ? l.qtyPerBox : '—'}
                        </Td>
                        <Td align="right" className="tabular">
                          {l.boxOrdered} {l.usesKanban ? 'box' : l.uom}
                        </Td>
                        <Td
                          align="right"
                          className={cn(
                            'tabular font-semibold',
                            l.boxShipped !== null && l.boxShipped < l.boxOrdered
                              ? 'text-warn'
                              : 'text-ink',
                          )}
                        >
                          {l.boxShipped ?? '—'} {l.usesKanban ? 'box' : l.uom}
                        </Td>
                        <Td align="right" className="tabular">
                          {(l.boxShipped ?? l.boxOrdered) * l.qtyPerBox} {l.uom}
                        </Td>
                        <Td sticky="right">{LINE_STATUS_LABEL[l.status] ?? l.status}</Td>
                      </Tr>
                    ))
                  )}
                </tbody>
              </Table>
            )}
          </Card>
        </Reveal>
      </div>

      <div className="mt-5 a-rise"><OrderActivityCard events={activity} /></div>

      <p className="mt-5 text-[14px] text-ink-muted">
        <Link href="/portal" className="font-semibold text-ink hover:underline">
          Kembali ke daftar order
        </Link>
        {sudahKirim
          ? ' · Bila jumlah kirim perlu diubah setelah konfirmasi, hubungi PPIC.'
          : ''}
      </p>
    </>
  );
}
