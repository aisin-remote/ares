import Link from 'next/link';
import { orderSheetDisplayNo, receiptCancelMode } from '@ares/domain';
import { notFound } from 'next/navigation';
import { Boxes, CheckCircle2, ScanLine, Truck } from 'lucide-react';
import { RECEIPT_STATUSES, type ReceiptStatus } from '@ares/contracts';
import { getReceiptCounts, listReceipts } from '@/lib/queries';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import { Card, CardHeader, CardBody, CardDivider } from '@/components/ui/card';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';
import { Reveal, Stagger, StaggerItem } from '@/components/motion/reveal';
import { OpenSessionForm } from '@/components/scan/open-session-form';
import { STATUS_LABEL, STATUS_TONE, waktu } from '@/components/picklist/status';
import { cn } from '@/components/ui/cn';
import { CancelReceipt } from '@/components/scan/cancel-receipt';
import { requirePermission, userPlantScope } from '@/lib/session';
import { WarehouseReceiving } from '@/components/scan/warehouse-receiving';

export const dynamic = 'force-dynamic';

const PER_PAGE = 25;

const SESI_LABEL: Record<ReceiptStatus, string> = {
  OPEN: 'Terbuka',
  CLOSED: 'Ditutup',
  CANCELLED: 'Dibatalkan',
};

/** Filter daftar: status sesi ditambah receipt lama yang menunggu konfirmasi (sebelum 2026-12-18). */
const FILTERS = [...RECEIPT_STATUSES, 'UNCONFIRMED'] as const;
type ReceiptFilter = (typeof FILTERS)[number];
const BELUM_DIKONFIRMASI = 'Belum dikonfirmasi';
/** Sama dengan API: gateway staging belum bisa mengirim GR pembalik. */
const REVERSAL_SUPPORTED = process.env.SAP_GATEWAY !== 'mssql';

const SESI_TONE: Record<ReceiptStatus, string> = {
  OPEN: 'border-live/40 bg-live/10 text-live',
  CLOSED: 'border-ok/40 bg-ok/10 text-ok',
  CANCELLED: 'border-line text-ink-muted',
};

/** Penerimaan: daftar sesi scan (F-34) dan pintu masuk ke layar stasiun. */
export default async function ReceivingPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string; status?: string }>;
}) {
  const [sp, user] = await Promise.all([searchParams, requirePermission('receipt.read')]);
  const plantId = userPlantScope(user);
  if (user.role === 'warehouse') return <WarehouseReceiving />;

  const page = Math.max(1, Math.floor(Number(sp.page ?? 1)) || 1);
  const status = sp.status ?? 'ALL';
  const filter = (FILTERS as readonly string[]).includes(status)
    ? (status as ReceiptFilter)
    : undefined;

  const [hitungan, { data, meta }] = await Promise.all([
    getReceiptCounts(plantId),
    listReceipts({ page, perPage: PER_PAGE, plantId: plantId, status: filter }),
  ]);

  const tautanHalaman = (p: number) =>
    `/receiving?status=${filter ?? 'ALL'}&page=${p}`;

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Penerimaan' }]}
        title="Penerimaan"
        description={`${hitungan.terbuka} sesi scan sedang berjalan · ${hitungan.boxHariIni} box diterima hari ini`}
      />

      {/*
       * Di handheld yang datang ke halaman ini hanya untuk menembak barcode
       * picklist, form dibuat paling atas; kartu angka menyusul di bawahnya.
       * Mulai lg susunannya kembali ke pola halaman daftar (PRD §10.3).
       */}
      <div className="flex flex-col gap-5">
        <Stagger className="order-2 grid gap-5 sm:grid-cols-3 lg:order-1">
          <StaggerItem>
            <StatCard
              label="Sesi terbuka"
              value={hitungan.terbuka}
              hint="masih discan di stasiun"
              icon={ScanLine}
            />
          </StaggerItem>
          <StaggerItem>
            <StatCard
              label="Ditutup hari ini"
              value={hitungan.ditutupHariIni}
              hint="penerimaan tersimpan di ARES"
              icon={CheckCircle2}
            />
          </StaggerItem>
          <StaggerItem>
            <StatCard label="Box diterima hari ini" value={hitungan.boxHariIni} icon={Boxes} />
          </StaggerItem>
        </Stagger>

        <Reveal className="order-1 lg:order-2">
          <Card>
            <CardHeader
              icon={ScanLine}
              title="Buka penerimaan"
              subtitle="Scan atau ketik kode Delivery Sheet untuk mulai menerima barang"
            />
            <CardDivider />
            <CardBody>
              <OpenSessionForm />
            </CardBody>
          </Card>
        </Reveal>

        <Reveal delayMs={60} className="order-3">
          <Card>
            <CardHeader
              icon={Truck}
              title="Sesi scan"
              subtitle={`${meta.total} sesi`}
            />
            <div className="flex flex-wrap gap-1.5 px-6 pb-5">
              {(['ALL', ...FILTERS] as const).map((s) => (
                <Link
                  key={s}
                  href={`/receiving?status=${s}`}
                  className={cn(
                    'rounded-full border px-3 py-1 text-[12px] font-semibold transition-colors',
                    status === s
                      ? 'border-ink bg-surface text-ink'
                      : 'border-line text-ink-muted hover:border-ink hover:text-ink',
                  )}
                >
                  {s === 'ALL' ? 'Semua' : s === 'UNCONFIRMED' ? BELUM_DIKONFIRMASI : SESI_LABEL[s]}
                </Link>
              ))}
            </div>
            <Table>
              <thead>
                <tr>
                  <Th>Receipt</Th>
                  <Th>Order Sheet</Th>
                  <Th>Supplier</Th>
                  <Th>Dibuka</Th>
                  <Th align="right">Box discan / dikirim</Th>
                  <Th>Sesi</Th>
                  <Th>Order Sheet</Th>
                  <Th>Aksi</Th>
                </tr>
              </thead>
              <tbody>
                {data.length === 0 ? (
                  <EmptyState colSpan={8}>
                    Belum ada sesi scan pada filter ini. Scan barcode Delivery Sheet di atas untuk
                    membuka sesi pertama.
                  </EmptyState>
                ) : (
                  data.map((r) => (
                    <Tr key={r.id}>
                      <Td strong className="tabular whitespace-nowrap">
                        <Link
                          href={
                            r.status === 'OPEN'
                              ? `/receiving/${r.publicId}`
                              : `/receiving/${r.publicId}/ringkasan`
                          }
                          className="hover:underline"
                        >
                          {r.receiptNo}
                        </Link>
                      </Td>
                      <Td className="tabular whitespace-nowrap">
                        <Link href={`/picklist/${r.picklistPublicId}`} className="hover:underline">
                          {orderSheetDisplayNo(r.picklistNo, r.revision)}
                        </Link>
                      </Td>
                      <Td>{r.vendorName}</Td>
                      <Td className="tabular whitespace-nowrap">{waktu(r.openedAt)}</Td>
                      <Td align="right" className="tabular">
                        {r.boxScanned} / {r.boxTarget}
                      </Td>
                      <Td>
                        <span
                          className={cn(
                            'inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-1 text-[12px] font-semibold',
                            r.unconfirmed ? 'border-warn/40 bg-warn/10 text-warn' : SESI_TONE[r.status],
                          )}
                        >
                          {r.unconfirmed ? BELUM_DIKONFIRMASI : SESI_LABEL[r.status]}
                        </span>
                      </Td>
                      <Td>
                        <span
                          className={cn(
                            'inline-flex items-center whitespace-nowrap rounded-full border px-2.5 py-1 text-[12px] font-semibold',
                            STATUS_TONE[r.picklistStatus] ?? 'border-line',
                          )}
                        >
                          {STATUS_LABEL[r.picklistStatus] ?? r.picklistStatus}
                        </span>
                      </Td>
                      <Td>
                        {r.status === 'CANCELLED' ||
                        (user?.role !== 'admin' && user?.role !== 'ppic') ? (
                          '—'
                        ) : receiptCancelMode(r.grStatus, REVERSAL_SUPPORTED) === 'LOCKED' ? (
                          <span className="whitespace-nowrap text-[12px] text-ink-muted">
                            Sudah dikirim ke SAP
                          </span>
                        ) : (
                          <CancelReceipt
                            id={r.publicId}
                            reversal={receiptCancelMode(r.grStatus, REVERSAL_SUPPORTED) === 'REVERSAL'}
                          />
                        )}
                      </Td>
                    </Tr>
                  ))
                )}
              </tbody>
            </Table>
          </Card>
        </Reveal>
      </div>

      {meta.totalPages > 1 ? (
        <div className="mt-5 flex items-center gap-4 text-[14px] text-ink-muted">
          <span>
            Halaman {meta.page} dari {meta.totalPages}
          </span>
          {meta.page > 1 ? (
            <Link
              href={tautanHalaman(meta.page - 1)}
              className="font-semibold text-ink hover:underline"
            >
              Sebelumnya
            </Link>
          ) : null}
          {meta.page < meta.totalPages ? (
            <Link
              href={tautanHalaman(meta.page + 1)}
              className="font-semibold text-ink hover:underline"
            >
              Berikutnya
            </Link>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
