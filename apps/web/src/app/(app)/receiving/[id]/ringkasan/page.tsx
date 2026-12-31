import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  ClipboardList,
  DoorClosed,
  FileText,
  Printer,
  ScanLine,
  UserRound,
} from 'lucide-react';
import { getReceiptDetail } from '@/lib/queries';
import { LiveSearch } from '@/components/ui/live-search';
import { Pagination } from '@/components/ui/pagination';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardHeader, CardDivider } from '@/components/ui/card';
import { InfoRow, InfoRowPair } from '@/components/ui/info-row';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';
import { Reveal } from '@/components/motion/reveal';
import { STATUS_LABEL, STATUS_TONE, jam, tanggal, waktu } from '@/components/picklist/status';
import { cn } from '@/components/ui/cn';
import { requirePermission, userPlantScope } from '@/lib/session';
import { matchesSearch, pageNumber, paginate, receiptMaterialDocument, orderSheetDisplayNo, searchText } from '@ares/domain';
import { ConfirmReceipt } from '@/components/scan/confirm-receipt';

export const dynamic = 'force-dynamic';

function receiptSheetReason(r: NonNullable<Awaited<ReturnType<typeof getReceiptDetail>>>) {
  if (r.status === 'OPEN') return 'Sesi penerimaan masih terbuka. Simpan penerimaan terlebih dahulu.';
  if (r.status === 'CANCELLED') return 'Sesi penerimaan ini sudah dibatalkan.';
  if (r.picklistType === 'CLAIM' || r.outbox?.status === 'SKIPPED')
    return 'Penerimaan ini tidak memerlukan GR sehingga tidak ada Receipt Sheet.';
  switch (r.outbox?.status) {
    case 'PENDING': return 'Data penerimaan masih dalam antrean pengiriman ke SAP.';
    case 'PROCESSING': return 'ARES sedang memproses pengiriman data penerimaan ke SAP.';
    case 'STAGED': return 'Data penerimaan sudah masuk staging. ARES masih menunggu konfirmasi GR dan nomor Material Document dari SAP.';
    case 'FAILED': return 'Proses GR gagal. Hubungi admin untuk memeriksa penerimaan ini.';
    case 'HELD': return 'Pengiriman GR tertahan. Hubungi admin untuk memeriksa data penerimaan.';
    case 'POSTED': return 'GR sudah tercatat, tetapi nomor Material Document belum valid. Hubungi admin untuk memeriksanya.';
    default: return r.confirmedAt
      ? 'Data penerimaan belum dikirim ke SAP.'
      : 'Penerimaan belum dikonfirmasi. Konfirmasikan penerimaan untuk memulai proses GR.';
  }
}

/** Ringkasan satu receipt (6.5.3): apa yang diterima, apa yang hilang, dan nasib GR-nya. */
export default async function ReceiptSummaryPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ q?: string; page?: string }>;
}) {
  const user = await requirePermission('receipt.read');
  const plantId = userPlantScope(user);
  const { id } = await params;
  const r = await getReceiptDetail(id, plantId);
  if (!r) notFound();

  const materialDocument = receiptMaterialDocument(r.status, r.outbox);
  const totalTarget = r.lines.reduce((n, l) => n + (l.usesKanban ? (l.boxShipped ?? l.boxOrdered) : 0), 0);
  const totalScanned = r.lines.reduce((n, l) => n + l.boxScanned, 0);
  const totalMissing = r.lines.reduce((n, l) => n + l.boxMissing, 0);
  const qtyByUnit = new Map<string, number>();
  for (const line of r.lines) qtyByUnit.set(line.uom, (qtyByUnit.get(line.uom) ?? 0) + line.pcsReceived);
  const receivedSummary = [...qtyByUnit].map(([uom, qty]) => `${qty.toLocaleString('id-ID')} ${uom}`).join(' · ');
  const missingManual = (line: typeof r.lines[number]) => Math.max(0, (line.boxShipped ?? line.boxOrdered) * line.qtyPerBox - line.pcsReceived);
  const missingParts = r.lines.filter((line) => line.usesKanban ? line.boxMissing > 0 : missingManual(line) > 0).length;
  const orderNo = orderSheetDisplayNo(r.picklistNo, r.revision);
  // Hanya receipt lama yang ditutup sebelum konfirmasi digabung ke penyimpanan (2026-12-18).
  const confirmation = r.status === 'CLOSED' && r.picklistType !== 'CLAIM' && !r.confirmedAt ? <ConfirmReceipt id={r.publicId}
    confirmedAt={null} canConfirm={user.permissions.includes('receipt.close')}
    receivedSummary={receivedSummary} /> : null;

  if (user.role === 'warehouse') {
    return (
      <div className="space-y-4">
        <Link
          href="/receiving"
          className="inline-flex min-h-11 items-center text-[14px] font-semibold text-ink-muted hover:text-ink"
        >
          ← Kembali ke Receiving
        </Link>
        <div>
          <h1 className="text-[24px] font-extrabold tracking-tight">Hasil penerimaan</h1>
          <p className="tabular mt-1 text-[13px] text-ink-muted">{r.receiptNo}</p>
        </div>
        <Card className="space-y-2 p-4">
          <h2 className="text-[16px] font-bold">{r.vendorName}</h2>
          <p className="tabular text-[15px] font-semibold">{orderNo}</p>
          <p className="text-[13px] text-ink-muted">
            {r.status === 'OPEN'
              ? 'Sesi masih terbuka'
              : r.status === 'CANCELLED'
                ? 'Sesi dibatalkan'
                : r.picklistType === 'CLAIM' ? 'Penerimaan claim tersimpan'
                  : r.confirmedAt ? 'Penerimaan tersimpan dan diteruskan ke SAP' : 'Penerimaan tersimpan, belum dikonfirmasi'}
          </p>
          <p className="text-[12px] text-ink-muted">
            Dibuka {waktu(r.openedAt)}
            {r.closedAt ? ` · ditutup ${waktu(r.closedAt)}` : ''}
          </p>
          {r.closedBy ? <p className="text-[12px] text-ink-muted">Petugas: {r.closedBy}</p> : null}
        </Card>
        <dl className="grid grid-cols-3 gap-2">
          <div className="rounded-2xl border border-line bg-card p-3">
            <dt className="text-[11px] text-ink-muted">Kanban diterima</dt>
            <dd className="tabular mt-1 text-[24px] font-extrabold text-ok">
              {totalScanned}
              <span className="text-[12px] font-normal text-ink-muted"> / {totalTarget}</span>
            </dd>
          </div>
          <div className="rounded-2xl border border-line bg-card p-3">
            <dt className="text-[11px] text-ink-muted">Kanban kurang</dt>
            <dd className="tabular mt-1 text-[24px] font-extrabold text-warn">{totalMissing}</dd>
          </div>
          <div className="rounded-2xl border border-line bg-card p-3">
            <dt className="text-[11px] text-ink-muted">Qty diterima</dt>
            <dd className="tabular mt-1 text-[24px] font-extrabold">{receivedSummary}</dd>
          </div>
        </dl>
        {r.note ? (
          <Card className="p-4">
            <h2 className="text-[14px] font-bold">Catatan penerimaan</h2>
            <p className="mt-2 whitespace-pre-wrap break-words text-[14px] text-ink-muted">
              {r.note}
            </p>
          </Card>
        ) : null}
        <section className="space-y-3" aria-labelledby="receipt-parts">
          <h2 id="receipt-parts" className="text-[17px] font-bold">
            Part diterima
          </h2>
          {r.lines.map((line) => (
            <Card key={line.id} className="p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-[17px] font-extrabold">{line.backNo}</h3>
                <span className="tabular text-[13px] font-semibold">{line.partNo}</span>
              </div>
              <p className="mt-1 break-words text-[13px] text-ink-muted">{line.partName}</p>
              <dl className="mt-3 grid grid-cols-3 gap-2 text-[12px]">
                <div>
                  <dt className="text-ink-muted">Dikirim</dt>
                  <dd className="tabular mt-1 font-bold">{line.boxShipped ?? line.boxOrdered} {line.usesKanban ? 'kanban' : line.uom}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">Diterima</dt>
                  <dd className="tabular mt-1 font-bold text-ok">{line.usesKanban ? line.boxScanned : line.pcsReceived} {line.usesKanban ? 'kanban' : line.uom}</dd>
                </div>
                <div>
                  <dt className="text-ink-muted">Kurang</dt>
                  <dd className="tabular mt-1 font-bold text-warn">{line.usesKanban ? line.boxMissing : missingManual(line)} {line.usesKanban ? 'kanban' : line.uom}</dd>
                </div>
              </dl>
            </Card>
          ))}
        </section>
        {confirmation}
        <Link
          href={r.status === 'OPEN' ? `/receiving/${r.publicId}` : '/receiving'}
          className="flex min-h-12 items-center justify-center gap-2 rounded-full bg-accent px-4 text-[14px] font-semibold text-white hover:bg-accent-soft"
        >
          <ScanLine className="size-4" aria-hidden />
          {r.status === 'OPEN' ? 'Lanjutkan scan' : 'Scan Delivery Sheet berikutnya'}
        </Link>
      </div>
    );
  }

  const sp = await searchParams;
  const q = searchText(sp.q);
  const { data: lines, meta } = paginate(r.lines.filter((l) => matchesSearch(q, l.partNo, l.partName, l.backNo)), pageNumber(sp.page));

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Penerimaan', href: '/receiving' }, { label: r.receiptNo }]}
        title={r.receiptNo}
        description={
          r.status === 'OPEN'
            ? 'Sesi masih terbuka — belum ada receipt'
            : `${totalScanned} dari ${totalTarget} kanban diterima · ${receivedSummary} masuk stok WH`
        }
        actions={
          <>
            {r.status === 'OPEN' && (
              <Link
                href={`/receiving/${r.publicId}`}
                className="inline-flex h-11 items-center gap-2 rounded-full bg-accent px-5 text-[14px] font-semibold text-white transition-colors hover:bg-accent-soft"
              >
                <ScanLine className="size-[18px]" strokeWidth={2.2} aria-hidden />
                Lanjutkan sesi
              </Link>
            )}
            {materialDocument ? (
              <a
                href={`/api/receipt/${r.publicId}/sheet`}
                className="inline-flex h-11 items-center gap-2 rounded-full border border-line bg-card px-5 text-[14px] font-semibold transition-colors hover:border-ink"
              >
                <Printer className="size-[18px]" strokeWidth={2} aria-hidden />
                Receipt Sheet
              </a>
            ) : (
              <button
                type="button"
                disabled
                aria-describedby="receipt-sheet-reason"
                className="inline-flex h-11 cursor-not-allowed items-center gap-2 rounded-full border border-line bg-card px-5 text-[14px] font-semibold text-ink-muted opacity-60"
              >
                <Printer className="size-[18px]" strokeWidth={2} aria-hidden />
                Receipt Sheet
              </button>
            )}
          </>
        }
      />

      {confirmation && <div className="mb-5">{confirmation}</div>}
      {!materialDocument && (
        <div role="status" className="mb-5 flex items-start gap-3 rounded-2xl border border-warn/35 bg-warn/10 p-4 text-sm">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warn" aria-hidden />
          <div>
            <p className="font-semibold text-warn">Receipt Sheet belum bisa diunduh</p>
            <p id="receipt-sheet-reason" className="mt-1 text-ink-soft">{receiptSheetReason(r)}</p>
          </div>
        </div>
      )}
      <Reveal>
        <Card>
          <CardHeader
            icon={FileText}
            title="Keterangan receipt"
            subtitle={
              <span className="flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    'inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-1 text-[12px] font-semibold',
                    STATUS_TONE[r.picklistStatus] ?? 'border-line',
                  )}
                >

                  Order Sheet {STATUS_LABEL[r.picklistStatus] ?? r.picklistStatus}
                </span>
                {materialDocument ? (
                  <span className="text-sm text-ink-soft">SAP Material Document · {materialDocument}</span>
                ) : null}
              </span>
            }
          />
          <CardDivider />
          <InfoRowPair>
            <InfoRow icon={Building2} label="Supplier">
              {r.vendorName}
            </InfoRow>
            <InfoRow icon={CalendarClock} label="Jadwal kedatangan">
              {tanggal(r.deliveryDate)} jam {jam(r.arrivalTime)} · cycle {r.cycle}
            </InfoRow>
            <InfoRow icon={DoorClosed} label="Sesi">
              dibuka {waktu(r.openedAt)}
              {r.closedAt ? ` · ditutup ${waktu(r.closedAt)}` : ' · masih terbuka'}
            </InfoRow>
            <InfoRow icon={UserRound} label="Ditutup oleh">
              {r.closedBy ?? '—'}
            </InfoRow>
          </InfoRowPair>
          {r.note ? (
            <>
              <CardDivider />
              <InfoRow icon={AlertTriangle} label="Alasan kanban kurang">
                {r.note}
              </InfoRow>
            </>
          ) : null}
        </Card>
      </Reveal>

      <Reveal delayMs={60} className="mt-5">
        <Card>
          <CardHeader
            icon={ClipboardList}
            title="Line Order Sheet"
            subtitle={
              missingParts > 0
                ? `${missingParts} part memiliki kekurangan penerimaan`
                : 'Semua barang diterima'
            }
            search={<LiveSearch placeholder="Cari part atau back number" />}
          />
          <Table>
            <thead>
              <tr>
                <Th>Part</Th>
                <Th>Back no.</Th>
                <Th align="right">Diorder</Th>
                <Th align="right">Dikirim</Th>
                <Th align="right">Diterima sesi ini</Th>
                <Th align="right">Qty diterima</Th>
                <Th align="right">Hilang</Th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 ? <EmptyState colSpan={7}>{q ? `Tidak ada part yang cocok dengan “${q}”.` : 'Belum ada part.'}</EmptyState> : lines.map((l) => (
                <Tr key={l.id}>
                  <Td strong>
                    {l.partNo}
                    <div className="text-[13px] font-normal text-ink-muted">{l.partName}</div>
                  </Td>
                  <Td className="font-extrabold text-ink">{l.backNo}</Td>
                  <Td align="right" className="tabular">
                    {l.boxOrdered} {l.usesKanban ? 'kanban' : l.uom}
                  </Td>
                  <Td align="right" className="tabular">
                    {l.boxShipped ?? '—'} {l.usesKanban ? 'kanban' : l.uom}
                  </Td>
                  <Td
                    align="right"
                    className={cn(
                      'tabular font-bold',
                      l.boxScanned > 0 ? 'text-ok' : 'text-ink-muted',
                    )}
                  >
                    {l.usesKanban ? l.boxScanned : l.pcsReceived} {l.usesKanban ? 'kanban' : l.uom}
                  </Td>
                  <Td align="right" className="tabular">
                    {l.pcsReceived} {l.uom}
                  </Td>
                  <Td
                    align="right"
                    className={cn(
                      'tabular font-bold',
                      l.boxMissing > 0 ? 'text-warn' : 'text-ink-muted',
                    )}
                  >
                    {l.usesKanban ? l.boxMissing : missingManual(l)} {l.usesKanban ? 'kanban' : l.uom}
                  </Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          <Pagination meta={meta} />
        </Card>
      </Reveal>
    </>
  );
}
