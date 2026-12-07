import { cn } from '../ui/cn';

const labels: Record<string, string> = {
  PENDING: 'Menunggu dikirim ke SAP', PROCESSING: 'Sedang dikirim ke SAP',
  STAGED: 'Sudah masuk staging SAP', POSTED: 'Berhasil diposting di SAP',
  FAILED: 'Pengiriman ke SAP gagal', HELD: 'Pengiriman perlu diperiksa', SKIPPED: 'Tidak perlu dikirim',
};

export function SapDeliveryStatus({ record }: { record: {
  status: string; sapDocNumber: string | null; lastError: string | null;
} | null }) {
  const status = record?.status;
  const simulation = record?.sapDocNumber?.startsWith('FAKE-');
  return <span className="inline-flex min-w-0 flex-col items-start gap-1">
    <span className={cn('inline-flex rounded-full border px-3 py-1 text-[12px] font-semibold',
      status === 'FAILED' ? 'border-ng/30 bg-ng/10 text-ng'
        : status === 'HELD' ? 'border-warn/30 bg-warn/10 text-warn'
          : status === 'POSTED' ? 'border-ok/30 bg-ok/10 text-ok' : 'border-line text-ink-soft')}>
      {simulation ? 'Simulasi; tidak dikirim ke SAP' : status ? labels[status] ?? 'Status pengiriman belum tersedia' : 'Menunggu diproses'}
    </span>
    {record?.sapDocNumber ? <span className="tabular text-[12px] text-ink-muted">Dokumen SAP {record.sapDocNumber}</span> : null}
    {status === 'STAGED' ? <span className="text-[12px] text-ink-muted">Data terkirim; hasil posting SAP belum dikonfirmasi.</span> : null}
    {record?.lastError && (status === 'FAILED' || status === 'HELD') ?
      <span className="break-words text-[12px] text-ng">{record.lastError}</span> : null}
  </span>;
}
