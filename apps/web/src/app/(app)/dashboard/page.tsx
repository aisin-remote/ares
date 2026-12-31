import Link from 'next/link';
import { redirect } from 'next/navigation';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  Clock3,
  Download,
  ListChecks,
  ListX,
  RefreshCw,
  Share2,
  Truck,
} from 'lucide-react';
import { OrderOverview } from '@/components/dashboard/order-overview';
import {
  countUnconfirmedReceipts,
  getDashboardSummary,
  getDeliveryDateRange,
  getMasterOptions,
  getNextCutoffPreviews,
} from '@/lib/queries';
import { matchesSearch, pageNumber, paginate, searchText } from '@ares/domain';
import { LiveSearch } from '@/components/ui/live-search';
import { Pagination } from '@/components/ui/pagination';
import { PageHeader } from '@/components/ui/page-header';
import { StatCard } from '@/components/ui/stat-card';
import { Card, CardDivider, CardHeader } from '@/components/ui/card';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';
import { Stagger, StaggerItem, Reveal } from '@/components/motion/reveal';
import { hariCutoff } from '@/components/picklist/status';
import { cn } from '@/components/ui/cn';
import { DeliveryGantt } from '@/components/dashboard/delivery-gantt';
import { requirePermission, userPlantScope } from '@/lib/session';

export const dynamic = 'force-dynamic';

/** Dashboard operasional PPIC dari keadaan transaksi saat ini (F-49). */
export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ start_date?: string; end_date?: string; plant?: string; q?: string; page?: string }>;
}) {
  const user = await requirePermission('picklist.read');
  // Supplier juga punya picklist.read. Redirect di layout tidak cukup: halaman dirender
  // paralel, jadi data semua supplier sudah ikut terkirim di isi respons.
  if (user.vendorId != null) redirect('/portal');
  if (user.role === 'warehouse') redirect('/receiving');
  const params = await searchParams;
  const { startDate, endDate } = getDeliveryDateRange(params);
  const now = new Date();
  const [plantOptions, cutoffPreviews, penerimaanBelum] = await Promise.all([
    getMasterOptions('plants'),
    getNextCutoffPreviews(now, userPlantScope(user)),
    countUnconfirmedReceipts(userPlantScope(user)),
  ]);
  const selectedPlant =
    params.plant && params.plant !== 'ALL'
      ? plantOptions.find((plant) => plant.short === params.plant)
      : undefined;
  const summary = await getDashboardSummary({
    startDate,
    endDate,
    plantId: userPlantScope(user),
    deliveryPlantId: selectedPlant?.value ?? null,
  });
  const q = searchText(params.q);
  const blocked = paginate(summary.blockedQueues.filter((row) =>
    matchesSearch(q, row.vendorName, row.partNo, row.reason)), pageNumber(params.page));
  const belumUnduh = summary.supplierTertinggal.reduce((n, row) => n + row.belumUnduh, 0);
  const belumKonfirmasi = summary.supplierTertinggal.reduce((n, row) => n + row.belumKonfirmasi, 0);
  // Cutoff tanpa jam: cutoff berikutnya yang sudah tercapai berarti hari ini.
  // ponytail: batas tetap 15 menit (tarik otomatis tiap 2 menit); jadikan setelan bila interval MES diubah jauh.
  const mesTerhenti = summary.mesSyncedAt !== null && now.getTime() - summary.mesSyncedAt.getTime() > 15 * 60_000;
  const cutoffDekat = cutoffPreviews
    .filter((item) => item.cutoffAt && item.cutoffAt.getTime() <= now.getTime())
    .sort((a, b) => a.vendorName.localeCompare(b.vendorName));
  const tindakan = [
    {
      key: 'download',
      title: `${belumUnduh} Order Sheet belum diunduh`,
      detail: 'Supplier sudah melewati batas waktu unduh.',
      href: '/picklist?status=ISSUED',
      icon: Download,
      tone: 'warn' as const,
      count: belumUnduh,
    },
    {
      key: 'confirm',
      title: `${belumKonfirmasi} pengiriman belum dikonfirmasi`,
      detail: 'Waktu kedatangan semakin dekat, supplier perlu diingatkan.',
      href: '/picklist?status=DOWNLOADED',
      icon: Truck,
      tone: 'warn' as const,
      count: belumKonfirmasi,
    },
    {
      key: 'receipt',
      title: `${penerimaanBelum} penerimaan belum dikonfirmasi`,
      detail: 'Data penerimaan belum diteruskan ke SAP.',
      href: '/receiving?status=UNCONFIRMED',
      icon: ClipboardCheck,
      tone: 'warn' as const,
      count: penerimaanBelum,
    },
    {
      key: 'blocked',
      title: `${summary.blockedQueues.length} antrean perlu diproses ulang`,
      detail: 'Order sebelumnya tertahan karena sisa PO. Sekarang order boleh melebihi sisa PO.',
      href: '/queue',
      icon: ListX,
      tone: 'danger' as const,
      count: summary.blockedQueues.length,
    },
    {
      key: 'sap',
      title: `${summary.grFailed} pengiriman data GR gagal`,
      detail: 'Periksa pesan kegagalan dan jalankan pengiriman ulang.',
      href: '/sap?status=FAILED',
      icon: AlertTriangle,
      tone: 'danger' as const,
      count: Number(summary.grFailed),
    },
    {
      key: 'mes',
      title: 'Konsumsi produksi berhenti masuk',
      detail: summary.mesSyncedAt
        ? `Data terakhir diambil ${summary.mesSyncedAt.toLocaleString('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}. Antrean order dan stok WH tidak bertambah.`
        : '',
      href: '/consumption',
      icon: RefreshCw,
      tone: 'danger' as const,
      count: mesTerhenti ? 1 : 0,
    },
    {
      key: 'staged',
      title: `${summary.grStaged} GR belum diproses SAP lebih dari 1 hari`,
      detail: 'Data sudah masuk staging, tetapi SAP belum membuat dokumen GR.',
      href: '/sap?status=STAGED',
      icon: Share2,
      tone: 'warn' as const,
      count: summary.grStaged,
    },
    {
      key: 'cutoff',
      title: `${cutoffDekat.length} supplier cutoff hari ini`,
      detail: cutoffDekat[0]
        ? `${cutoffDekat[0].vendorName}${cutoffDekat.length > 1 ? ` dan ${cutoffDekat.length - 1} lainnya` : ''} — Order Sheet bisa diterbitkan.`
        : '',
      href: '/queue',
      icon: Clock3,
      tone: 'warn' as const,
      count: cutoffDekat.length,
    },
  ].filter((item) => item.count > 0
    && ((item.key !== 'sap' && item.key !== 'staged') || user.role === 'admin')
    && (item.key !== 'mes' || user.permissions.includes('mes.read')));

  return (
    <>
      <PageHeader
        crumbs={[{ label: 'Dashboard' }]}
        title="Dashboard"
        description="Ringkasan Order Sheet, supplier, dan integrasi GR saat ini"
      />

      <Reveal className="mb-5">
        <Card>
          <CardHeader
            icon={ListChecks}
            title="Perlu tindakan Anda"
            subtitle={
              tindakan.length
                ? `${tindakan.length} jenis pekerjaan perlu diperiksa`
                : 'Tidak ada pekerjaan mendesak saat ini'
            }
          />
          <CardDivider />
          {tindakan.length ? (
            <div className="grid gap-px bg-line sm:grid-cols-2 xl:grid-cols-3">
              {tindakan.map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.key}
                    href={item.href}
                    className="group flex min-w-0 items-start gap-3 bg-card px-5 py-4 transition-colors hover:bg-surface"
                  >
                    <span
                      className={cn(
                        'grid size-10 shrink-0 place-items-center rounded-xl',
                        item.tone === 'danger' ? 'bg-ng/10 text-ng' : 'bg-warn/10 text-warn',
                      )}
                    >
                      <Icon className="size-[18px]" strokeWidth={2} aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-bold text-ink">{item.title}</span>
                      <span className="mt-1 block text-[12px] leading-5 text-ink-muted">
                        {item.detail}
                      </span>
                    </span>
                    <ChevronRight
                      className="mt-2 size-4 shrink-0 text-ink-muted transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                      aria-hidden
                    />
                  </Link>
                );
              })}
            </div>
          ) : (
            <div className="flex items-center gap-3 px-5 py-5 text-[14px] text-ok">
              <CheckCircle2 className="size-5 shrink-0" strokeWidth={2} aria-hidden />
              Semua aman. Belum ada order, antrean, atau GR yang perlu ditindaklanjuti.
            </div>
          )}
        </Card>
      </Reveal>

      <Stagger className="grid gap-5 sm:grid-cols-2 xl:grid-cols-5">
        <StaggerItem>
          <StatCard
            label="Order Sheet hari ini"
            value={summary.totalPicklistHariIni}
            hint="semua status"
            icon={ClipboardList}
          />
        </StaggerItem>
        <StaggerItem>
          <StatCard
            label="Belum diunduh"
            value={belumUnduh}
            hint="Order Sheet supplier"
            icon={Download}
          />
        </StaggerItem>
        <StaggerItem>
          <StatCard
            label="Belum dikonfirmasi"
            value={belumKonfirmasi}
            hint="pengingat konfirmasi"
            icon={ClipboardList}
          />
        </StaggerItem>
        <StaggerItem>
          <StatCard
            label="GR gagal"
            value={summary.grFailed}
            hint={`${summary.outboxPending} menunggu kirim`}
            icon={AlertTriangle}
          />
        </StaggerItem>
        <StaggerItem>
          <StatCard
            label="Antrean perlu diproses ulang"
            value={summary.blockedQueues.length}
            hint="sebelumnya tertahan karena sisa PO"
            icon={ListX}
          />
        </StaggerItem>
      </Stagger>

      <Reveal>
        <DeliveryGantt
          schedules={summary.deliverySchedule}
          today={summary.deliveryWindow.today}
          startDate={startDate}
          endDate={endDate}
          plants={[
            { value: 'ALL', label: 'ALL' },
            ...plantOptions.map((plant) => ({ value: plant.short!, label: plant.short! })),
          ]}
          selectedPlant={selectedPlant?.short ?? 'ALL'}
        />
      </Reveal>

      <Reveal className="mt-5">
        <OrderOverview summary={summary} />
      </Reveal>

      {summary.blockedQueues.length > 0 ? (
        <Reveal className="mt-5">
          <Card>
            <CardHeader
              icon={ListX}
              title="Antrean yang sebelumnya tertahan karena sisa PO"
              subtitle="Jalankan kembali cutoff. Order boleh melebihi sisa PO selama item PO masih aktif."
              search={<LiveSearch placeholder="Cari supplier atau part" />}
            />
            <Table>
              <thead>
                <tr>
                  <Th>Supplier</Th>
                  <Th>Part</Th>
                  <Th align="right">Pcs antrean</Th>
                  <Th>Cutoff</Th>
                  <Th>Alasan</Th>
                </tr>
              </thead>
              <tbody>
                {blocked.data.length === 0 ? <EmptyState colSpan={5}>Tidak ada antrean yang cocok dengan “{q}”.</EmptyState> : blocked.data.map((row) => (
                  <Tr key={row.id}>
                    <Td strong>{row.vendorName}</Td>
                    <Td className="tabular">{row.partNo}</Td>
                    <Td align="right" className="tabular">
                      {row.pcs}
                    </Td>
                    <Td className="tabular whitespace-nowrap">
                      {hariCutoff(row.cutoffAt)}
                    </Td>
                    <Td className="max-w-xl text-[12px] text-ng">{row.reason}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
            <Pagination meta={blocked.meta} />
          </Card>
        </Reveal>
      ) : null}
    </>
  );
}
