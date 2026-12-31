import { AlertTriangle, Database, Factory, RefreshCw } from 'lucide-react';
import { pageNumber, searchText } from '@ares/domain';
import { listConsumptionFailures, listConsumptions } from '@/lib/queries';
import { getMesStatus } from '@/lib/mes-api';
import { LiveSearch } from '@/components/ui/live-search';
import { Pagination } from '@/components/ui/pagination';
import { PageHeader } from '@/components/ui/page-header';
import { Card, CardBody, CardHeader } from '@/components/ui/card';
import { Table, Td, Th, Tr, EmptyState } from '@/components/ui/table';
import { MesActions } from '@/components/mes/mes-actions';
import { StatCard } from '@/components/ui/stat-card';
import { Reveal, Stagger, StaggerItem } from '@/components/motion/reveal';
import { ReverseConsumption } from '@/components/queue/reverse-consumption';
import { requirePermission } from '@/lib/session';

export const dynamic = 'force-dynamic';

const waktu = (value: Date) => value.toLocaleString('id-ID', {
  timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

function sumber(key: string) {
  const match = /^SAPGM:[a-f0-9]{16}:(\d+):(\d+)$/.exec(key);
  return match ? `SAP · Dokumen ${match[1]} · Item ${match[2]}` : key;
}

export default async function ConsumptionPage({ searchParams }: {
  searchParams: Promise<{ q?: string; fq?: string; line?: string; from?: string; to?: string; page?: string; failPage?: string }>;
}) {
  await requirePermission('mes.read');
  const sp = await searchParams;
  // Dua tabel, dua pencarian: `q` untuk riwayat, `fq` untuk yang belum tercatat.
  const q = searchText(sp.q) || undefined;
  const fq = searchText(sp.fq) || undefined;
  const opts = {
    line: sp.line?.trim() || undefined,
    from: sp.from || undefined,
    to: sp.to || undefined,
    perPage: 25,
  };
  // Status sinkron dibaca dari API; bila API tidak terjangkau riwayat tetap tampil.
  const [{ data: rows, meta }, { data: failures, meta: failMeta }, mes] = await Promise.all([
    listConsumptions({ ...opts, q, page: pageNumber(sp.page) }), listConsumptionFailures({ ...opts, q: fq, page: pageNumber(sp.failPage) }),
    getMesStatus().catch(() => null)]);
  return <>
    <PageHeader
      crumbs={[{ label: 'Logistik' }, { label: 'Konsumsi' }]}
      title="Konsumsi produksi"
      description={`${meta.total} pemakaian komponen · ${failMeta.total} transaksi perlu diperbaiki`}
      actions={<form action="/consumption" className="flex flex-wrap items-center gap-2">
        {q ? <input type="hidden" name="q" value={q} /> : null}
        {fq ? <input type="hidden" name="fq" value={fq} /> : null}
        <input name="line" defaultValue={sp.line ?? ''} placeholder="Line" className="h-10 w-24 rounded-full border border-line bg-card px-3 text-sm outline-none focus:border-line-strong" />
        <input type="date" name="from" defaultValue={sp.from ?? ''} aria-label="Dari tanggal" className="h-10 rounded-full border border-line bg-card px-3 text-sm" />
        <input type="date" name="to" defaultValue={sp.to ?? ''} aria-label="Sampai tanggal" className="h-10 rounded-full border border-line bg-card px-3 text-sm" />
        <button className="h-10 rounded-full bg-accent px-4 text-sm font-semibold text-white">Filter</button>
      </form>}
    />

    {/* Dulu halaman Sinkron MES sendiri (/mes); dipindah ke sini 2026-12-21. */}
    {mes ? <>
      <Stagger className="mb-5 grid gap-5 sm:grid-cols-3">
        <StaggerItem><StatCard label="Berhasil tercatat" value={mes.processed ?? mes.fake.PROCESSED ?? 0} hint={mes.syncedAt ? `terakhir diambil ${waktu(new Date(mes.syncedAt))}` : 'belum pernah diambil'} icon={RefreshCw} /></StaggerItem>
        <StaggerItem><StatCard label="Belum tercatat" value={mes.failures} hint="menunggu data master diperbaiki" icon={AlertTriangle} /></StaggerItem>
        <StaggerItem><StatCard label="Nomor transaksi terakhir" value={Number(mes.cursor ?? 0) || 0} hint={mes.gateway === 'staging' ? 'dari SAP' : 'dari MES'} icon={Database} /></StaggerItem>
      </Stagger>
      <Reveal><Card className="mb-5">
        <CardHeader icon={RefreshCw} title={mes.gateway === 'staging' ? 'Pengambilan data pemakaian dari SAP' : 'Pengambilan data produksi dari MES'}
          subtitle={`${mes.gateway === 'fake' ? `Mode uji: ${mes.fake.PENDING ?? 0} menunggu, ${mes.fake.PROCESSED ?? 0} selesai, ${mes.fake.FAILED ?? 0} gagal.` : mes.gateway === 'staging' ? 'Material yang keluar dari gudang ke produksi dicatat sebagai pemakaian.' : 'Hasil produksi dari MES dicatat sebagai pemakaian komponen.'} ${mes.enabled ? `Data diambil otomatis tiap ${mes.intervalSec >= 60 ? `${Math.round(mes.intervalSec / 60)} menit` : `${mes.intervalSec} detik`}.` : 'Pengambilan otomatis sedang mati.'}`} />
        <CardBody className="border-t border-line"><MesActions fake={mes.gateway === 'fake'} /></CardBody>
      </Card></Reveal>
    </> : <p className="mb-5 text-sm text-warn">Status pengambilan data tidak bisa dibaca. Hubungi admin ARES.</p>}

    {failMeta.total > 0 || fq ? <Reveal><Card className="mb-5 border-ng/30">
      <CardHeader icon={AlertTriangle} title="Pemakaian yang belum tercatat" subtitle="Perbaiki data sesuai kolom Masalah. Setelah itu sistem mencoba lagi otomatis."
        search={<LiveSearch param="fq" pageParams={['failPage']} placeholder="Cari transaksi, part, atau masalah" />} />
      <Table><thead><tr><Th>No. transaksi</Th><Th>Part</Th><Th>Lokasi</Th><Th align="right">Qty</Th><Th>Waktu</Th><Th>Masalah</Th></tr></thead>
        <tbody>{failures.length === 0 ? <EmptyState colSpan={6}>Tidak ada transaksi yang cocok dengan “{fq}”.</EmptyState> : failures.map((row) => <Tr key={row.id}>
          <Td strong className="tabular">{row.recordId}</Td><Td>{row.partNo}</Td><Td className="whitespace-nowrap">{row.line.replace('>', ' → ')}</Td>
          <Td align="right" className="tabular">{row.qty.toLocaleString('id-ID')}</Td><Td className="whitespace-nowrap">{waktu(row.occurredAt)}</Td><Td className="text-ng">{row.error}</Td>
        </Tr>)}</tbody>
      </Table>
      <Pagination meta={failMeta} param="failPage" />
    </Card></Reveal> : null}

    <Reveal><Card>
      <CardHeader icon={Factory} title="Riwayat konsumsi" subtitle="Terbaru di atas; satu hasil produksi dapat menjadi beberapa komponen BOM."
        search={<LiveSearch placeholder="Cari sumber, part, atau supplier" />} />
      <Table><thead><tr><Th>Sumber</Th><Th>Part jadi</Th><Th>Komponen</Th><Th>Supplier</Th><Th align="right">Qty (pcs)</Th><Th align="right">Kanban</Th><Th>Line</Th><Th>Produksi</Th><Th>Status</Th><Th>Aksi</Th></tr></thead>
        <tbody>{rows.length === 0 ? <EmptyState colSpan={10}>{q ? `Tidak ada pemakaian yang cocok dengan “${q}”.` : 'Belum ada pemakaian pada filter ini. Tekan Ambil data sekarang untuk mengambil data terbaru.'}</EmptyState> : rows.map((row) => <Tr key={row.id}>
          <Td className="tabular">{sumber(row.sourceKey)}</Td><Td>{row.parentPartNo}</Td><Td strong>{row.componentPartNo}<span className="ml-2 font-normal text-ink-muted">{row.componentName}</span></Td>
          <Td>{row.vendorName}</Td><Td align="right" className="tabular font-semibold">{row.qty.toLocaleString('id-ID')}</Td>
          {/* Ekuivalen kanban memakai qty/box part supplier antreannya; konsumsi jarang pas satu box. */}
          <Td align="right" className="tabular whitespace-nowrap"><span className="font-semibold text-ink">{(row.qty / row.qtyPerBox).toLocaleString('id-ID', { maximumFractionDigits: 2 })} kanban</span><span className="mt-0.5 block text-[11px] text-ink-muted">{row.qtyPerBox} pcs/kanban</span></Td>
          <Td>{row.line}</Td><Td className="whitespace-nowrap">{waktu(row.occurredAt)}</Td>
          <Td>{row.reversedAt ? <span className="font-semibold text-ng">Dibatalkan</span> : Number(row.closedQueueCount) > 0 ? <span className="font-semibold text-ink-muted">Sudah cutoff</span> : <span className="font-semibold text-ok">Aktif</span>}</Td>
          <Td>{row.id === Number(row.firstConsumptionId) && !row.reversedAt && Number(row.closedQueueCount) === 0 ? <ReverseConsumption id={row.id} /> : '—'}</Td>
        </Tr>)}</tbody>
      </Table>
      <Pagination meta={meta} />
    </Card></Reveal>
  </>;
}
