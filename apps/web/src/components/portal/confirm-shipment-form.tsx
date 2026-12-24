'use client';

import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, AlertTriangle, Loader2, Truck } from 'lucide-react';
import { confirmShipmentAction } from '@/app/(portal)/portal/actions';
import { Table, Th, Td, Tr } from '../ui/table';
import { cn } from '../ui/cn';
import { unduhSetelahSiap } from './download-ready';
import { useFeedback } from '../ui/feedback-provider';

const INPUT =
  'h-11 rounded-2xl border border-line bg-field px-4 text-[15px] outline-none transition-colors duration-200 focus:border-line-strong focus:bg-card';
const LABEL = 'mb-2 block text-[14px] font-semibold';

interface Line {
  id: number;
  partNo: string;
  partName: string;
  backNo: string;
  boxOrdered: number;
  qtyPerBox: number;
  usesKanban: boolean;
  uom: string;
}


/**
 * Konfirmasi kirim supplier (F-30, 6.3).
 *
 * Box dikirim per line diisi langsung di tabel muatan, bawaan = box diorder:
 * supplier memeriksa ringkasan sebelum menyimpan pengiriman.
 * Kurang dari order boleh, lebih tidak (6.3.1) — dibatasi di input dan
 * ditolak lagi oleh API. Apa yang terjadi pada sisa (dibatalkan atau jadi
 * revisi) diputuskan kebijakan supplier di pabrik, bukan di layar ini.
 */
export function ConfirmShipmentForm({
  orderNo,
  picklistId,
  lines,
  defaultEta,
  earlyPrint,
}: {
  orderNo: string;
  picklistId: string;
  lines: Line[];
  /** Tanggal + jam kedatangan picklist sebagai nilai awal ETA (datetime-local). */
  defaultEta: string;
  earlyPrint: boolean;
}) {
  const [shipped, setShipped] = useState<Record<number, string>>(
    Object.fromEntries(lines.map((l) => [l.id, String(l.boxOrdered)])),
  );
  const [eta, setEta] = useState(defaultEta);
  const [vehicleNo, setVehicleNo] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sibuk, setSibuk] = useState(false);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const feedback = useFeedback();
  const dialog = useRef<HTMLDialogElement>(null);

  const angka = (id: number) => Number(shipped[id] ?? 0);
  const totalCards = lines.reduce((n, l) => n + (l.usesKanban ? angka(l.id) : 0), 0);
  const totalKurang = lines.reduce((n, l) => n + Math.max(0, l.boxOrdered - angka(l.id)), 0);
  const cacat = lines.find(
    (l) => !Number.isInteger(angka(l.id)) || angka(l.id) < 0 || angka(l.id) > l.boxOrdered,
  );

  function review() {
    setError(null);
    if (cacat) {
      setError(`Jumlah kirim ${cacat.partNo} harus bilangan bulat dari 0 sampai ${cacat.boxOrdered}.`);
      return;
    }
    if (!lines.some(l => angka(l.id) > 0)) {
      setError('Isi jumlah kirim untuk minimal satu part.');
      return;
    }
    dialog.current?.showModal();
  }

  async function kirim() {
    if (sibuk || pending || !dialog.current?.open) return;
    setSibuk(true);
    const res = await confirmShipmentAction(picklistId, {
      lines: lines.map((l) => ({ picklistLineId: l.id, boxShipped: angka(l.id) })),
      eta: eta ? new Date(eta).toISOString() : undefined,
      vehicleNo: vehicleNo.trim() || undefined,
      note: note.trim() || undefined,
    });
    dialog.current?.close();
    setSibuk(false);
    if ('error' in res) {
      setError(res.error);
      return;
    }
    feedback.success(
      'Konfirmasi pengiriman tersimpan',
      `${res.short && res.revision
        ? `Kekurangan dibuat menjadi Order Sheet recovery revisi ${res.revision.revision}. `
        : ''}Delivery Sheet diunduh otomatis begitu selesai dibuat.`,
    );
    startTransition(() => router.refresh());
    // F-30: supplier tidak perlu ingat mengunduh lembar yang discan gudang (F-34).
    void unduhSetelahSiap(`/api/picklist/${picklistId}/delivery`).then((ok) => {
      if (!ok) feedback.info('Delivery Sheet belum siap', 'Unduh dari tombol Delivery Sheet PDF beberapa saat lagi.');
    });
  }

  return (
    <div>
      <Table>
        <thead>
          <tr>
            <Th>Part</Th>
            <Th>Back no</Th>
            <Th align="right">Diorder</Th>
            <Th align="right">Dikirim</Th>
            <Th align="right">Qty aktual</Th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => {
            const n = angka(l.id);
            const kurang = n < l.boxOrdered;
            return (
              <Tr key={l.id}>
                <Td strong className="whitespace-nowrap">
                  <span className="tabular">{l.partNo}</span>
                  <span className="ml-2 font-normal text-ink-muted">{l.partName}</span>
                </Td>
                <Td className="tabular">{l.backNo}</Td>
                <Td align="right" className="tabular">
                  {l.boxOrdered} {l.usesKanban ? 'box' : l.uom}
                </Td>
                <Td align="right">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={l.boxOrdered}
                    step={1}
                    value={shipped[l.id] ?? ''}
                    onChange={(e) => setShipped((old) => ({ ...old, [l.id]: e.target.value }))}
                    aria-label={`Qty dikirim ${l.partNo} (${l.usesKanban ? 'box' : l.uom})`}
                    className={cn(
                      'tabular h-10 w-24 rounded-2xl border bg-field px-3 text-right text-[15px] font-semibold outline-none transition-colors focus:bg-card',
                      kurang ? 'border-warn text-warn' : 'border-line focus:border-line-strong',
                    )}
                  />
                </Td>
                <Td align="right" className="tabular">
                  {Number.isFinite(n) ? n * l.qtyPerBox : '—'} {l.uom}
                </Td>
              </Tr>
            );
          })}
        </tbody>
      </Table>

      <div className="grid gap-5 border-t border-line px-6 py-5 sm:grid-cols-2">
        <div>
          <label htmlFor="eta" className={LABEL}>
            Perkiraan tiba (ETA)
          </label>
          <input
            id="eta"
            type="datetime-local"
            value={eta}
            onChange={(e) => setEta(e.target.value)}
            className={cn(INPUT, 'w-full')}
          />
        </div>
        <div>
          <label htmlFor="kendaraan" className={LABEL}>
            Nomor kendaraan
          </label>
          <input
            id="kendaraan"
            value={vehicleNo}
            onChange={(e) => setVehicleNo(e.target.value)}
            maxLength={32}
            placeholder="B 1234 XYZ"
            className={cn(INPUT, 'w-full uppercase')}
          />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor="catatan" className={LABEL}>
            Catatan untuk gudang <span className="font-normal text-ink-muted">(opsional)</span>
          </label>
          <input
            id="catatan"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={255}
            placeholder="Nama sopir, kemasan berbeda, dsb."
            className={cn(INPUT, 'w-full')}
          />
        </div>
      </div>

      {totalKurang > 0 ? (
        <p className="mx-6 mb-4 flex items-start gap-2 rounded-card border border-warn/40 bg-warn/10 px-4 py-3 text-[14px] text-warn">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />
          <span>
            Jumlah kirim kurang dari order. Sisa pengiriman diproses terpisah.
            {earlyPrint && lines.some((l) => l.usesKanban && angka(l.id) < l.boxOrdered) && (
              <> Untuk tiap part, gunakan kanban mulai dari serial terkecil sesuai jumlah box yang dikirim.
                Pisahkan kartu sisanya. Jika ada order recovery, gunakan cetakan recovery dan musnahkan kartu lama yang tersisa.</>
            )}
          </span>
        </p>
      ) : null}

      <div className="flex flex-col gap-3 border-t border-line px-6 py-5 sm:flex-row sm:items-center sm:justify-between">
        {error ? (
          <p role="alert" className="flex items-center gap-1.5 text-[13px] text-ng">
            <AlertCircle className="size-3.5 shrink-0" strokeWidth={2} aria-hidden />
            {error}
          </p>
        ) : (
          <p className="text-[13px] text-ink-muted">
            {totalCards > 0 && !cacat
              ? 'Setelah konfirmasi, PDF kanban akan berisi ' + totalCards + ' kartu sesuai jumlah box yang dikirim.'
              : 'Periksa kembali jumlah barang sebelum konfirmasi kirim.'}
          </p>
        )}
        <button
          type="button"
          onClick={review}
          aria-haspopup="dialog"
          disabled={sibuk || pending}
          className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-full bg-accent px-5 text-[14px] font-semibold text-white transition-colors hover:bg-accent-soft disabled:cursor-not-allowed disabled:opacity-50"
        >
          {sibuk ? (
            <Loader2 className="size-[18px] animate-spin" strokeWidth={2} aria-hidden />
          ) : (
            <Truck className="size-[18px]" strokeWidth={2.2} aria-hidden />
          )}
          {sibuk ? 'Sedang menyimpan…' : 'Konfirmasi kirim'}
        </button>
      </div>
      <dialog
        ref={dialog}
        aria-labelledby="shipment-review-title"
        onCancel={event => { if (sibuk) event.preventDefault(); }}
        className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100vw-2rem)] max-w-lg overflow-y-auto rounded-card border border-line bg-card p-0 text-ink shadow-shell backdrop:bg-black/50 backdrop:backdrop-blur-[2px]"
      >
        <div className="space-y-4 p-5 sm:p-6">
          <div>
            <h2 id="shipment-review-title" className="text-xl font-bold">Konfirmasi pengiriman?</h2>
            <p className="mt-1 text-sm text-ink-muted">Order Sheet {orderNo}</p>
          </div>
          <div className="text-sm">
            <div className="flex justify-between gap-3 pb-2 text-ink-muted">
              <span>Part</span><span>Dikirim / dipesan</span>
            </div>
            {lines.map(l => {
              const qty = angka(l.id);
              const unit = l.usesKanban ? 'box' : l.uom;
              return (
                <div key={l.id} className="flex justify-between gap-3 border-t border-line py-2.5">
                  <div className="min-w-0 break-words">
                    <div className="font-semibold">{l.partNo}</div>
                    <div className="text-xs text-ink-muted">{l.partName}</div>
                  </div>
                  <div className="tabular shrink-0 text-right">
                    <strong>{qty} / {l.boxOrdered} {unit}</strong>
                    {qty < l.boxOrdered && <div className="text-xs text-warn">Sisa {l.boxOrdered - qty} {unit}</div>}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="space-y-1 rounded-2xl bg-surface p-4 text-sm">
            {eta && <p>Perkiraan tiba {new Date(eta).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}</p>}
            {vehicleNo.trim() && <p>Kendaraan {vehicleNo.trim().toUpperCase()}</p>}
            {totalCards > 0 && <p className="font-semibold">{totalCards} kanban untuk pengiriman ini</p>}
          </div>
          {totalKurang > 0 && <p className="text-sm text-warn">Pengiriman sebagian. Sisa barang akan diproses terpisah.</p>}
          <p className="text-sm text-ink-soft">Pastikan jumlahnya sesuai muatan. Setelah konfirmasi, Anda tidak bisa mengubahnya sendiri.</p>
        </div>
        <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t border-line bg-card p-4">
          <button type="button" disabled={sibuk} onClick={() => dialog.current?.close()}
            className="h-11 rounded-full border border-line px-5 text-sm font-semibold hover:border-ink">Kembali</button>
          <button type="button" disabled={sibuk || pending} onClick={() => void kirim()}
            className="h-11 rounded-full bg-accent px-5 text-sm font-semibold text-white hover:bg-accent-soft disabled:opacity-50">
            {sibuk ? 'Menyimpan…' : 'Ya, konfirmasi kirim'}
          </button>
        </div>
      </dialog>
    </div>
  );
}
