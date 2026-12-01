'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertCircle, AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { issueManualAction, loadOrderPoAction } from '@/app/(app)/picklist/actions';
import type { OrderOption, OrderPoWindow } from '@/lib/queries';
import { SelectSearch } from '@/components/ui/select-search';
import { cn } from '@/components/ui/cn';
import { useFeedback } from '@/components/ui/feedback-provider';
import { isPoValidForDelivery } from '@ares/domain';

const INPUT =
  'h-11 w-full rounded-2xl border border-line bg-surface px-4 text-[15px] outline-none transition-colors duration-200 focus:border-line-strong focus:bg-card';
const LABEL = 'mb-2 block text-[14px] font-semibold';

function kosongkanJumlah(parts: OrderOption['parts']): Record<number, string> {
  return Object.fromEntries(parts.map((part) => [part.id, '0']));
}

/** PO bulan tanggal kirim (F-44) beserta sisanya; dihitung server, di sini hanya dijumlah. */
function poTersedia(part: OrderOption['parts'][number], deliveryDate: string) {
  // Aturan yang sama dengan API (pickPoItem): hanya PO bulanan yang bulannya = bulan kirim.
  const berlaku = /^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)
    ? part.poWindows.filter((po) => isPoValidForDelivery(po, deliveryDate))
    : [];
  return {
    sisa: berlaku.reduce((total, po) => total + po.remainingPcs, 0),
    qtyPo: berlaku.reduce((total, po) => total + po.openQty, 0),
    nomor: berlaku.map((po) => `PO ${po.sapPoNo}/${po.item}: sisa ${po.remainingPcs} dari ${po.openQty} ${part.uom}`).join('\n'),
  };
}

/**
 * Order manual PPIC (F-17).
 *
 * Semua part supplier aktif supplier langsung ditampilkan. Nilai 0 berarti tidak
 * ikut order; hanya baris positif yang dikirim ke API sebagai satu order.
 */
export function ManualOrderForm({
  vendors,
  defaultDeliveryDate,
}: {
  vendors: OrderOption[];
  defaultDeliveryDate: string;
}) {
  const [vendorId, setVendorId] = useState<number | ''>(vendors[0]?.id ?? '');
  const [deliveryDate, setDeliveryDate] = useState(defaultDeliveryDate);
  const [note, setNote] = useState('');
  const [boxesByPart, setBoxesByPart] = useState<Record<number, string>>(() =>
    kosongkanJumlah(vendors[0]?.parts ?? []),
  );
  const [error, setError] = useState<string | null>(null);
  const [sibuk, setSibuk] = useState(false);
  const [livePo, setLivePo] = useState<{ vendorId: number; date: string; po: Record<number, OrderPoWindow[]> } | null>(null);
  const [poError, setPoError] = useState<string | null>(null);
  const [poAttempt, setPoAttempt] = useState(0);
  const router = useRouter();
  const feedback = useFeedback();

  const selectedVendor = vendors.find((v) => v.id === vendorId);
  const poReady = livePo?.vendorId === vendorId && livePo.date === deliveryDate;
  const poBusy = Boolean(selectedVendor && deliveryDate && !poReady && !poError);
  const vendor = selectedVendor && { ...selectedVendor, parts: selectedVendor.parts.map(part => ({ ...part, poWindows: poReady ? livePo.po[part.id] ?? [] : [] })) };
  useEffect(() => {
    let cancelled = false;
    setPoError(null);
    setLivePo(null);
    if (vendorId === '' || !deliveryDate) return;
    void loadOrderPoAction(vendorId, deliveryDate).then(result => {
      if (cancelled) return;
      if ('error' in result) setPoError(result.error ?? 'PO staging belum dapat dibaca.');
      else setLivePo({ vendorId, date: deliveryDate, po: result.po });
    }).catch(() => { if (!cancelled) setPoError('PO staging belum dapat dibaca. Coba kembali.'); });
    return () => { cancelled = true; };
  }, [vendorId, deliveryDate, poAttempt]);
  const jumlahDipilih = (vendor?.parts ?? []).filter(
    (part) => Number(boxesByPart[part.id] ?? 0) > 0,
  ).length;
  const totalBox = (vendor?.parts ?? []).reduce(
    (total, part) => total + (part.usesKanban ? Math.max(0, Number(boxesByPart[part.id] ?? 0) || 0) : 0),
    0,
  );
  const masalahMaster = [
    !vendor?.sapVendorNo ? 'Nomor SAP supplier belum diisi.' : null,
    !vendor?.cutoffs.length ? 'Jadwal cutoff supplier belum tersedia.' : null,
    !vendor?.parts.length ? 'Part supplier aktif belum tersedia.' : null,
  ].filter((item): item is string => Boolean(item));
  const partTanpaPo = (vendor?.parts ?? []).filter((part) => poTersedia(part, deliveryDate).sisa <= 0);
  const partDipilihBermasalah = (vendor?.parts ?? []).filter((part) => {
    const box = Math.max(0, Number(boxesByPart[part.id] ?? 0) || 0);
    return box > 0 && box * part.qtyPerBox > poTersedia(part, deliveryDate).sisa;
  });

  function gantiVendor(id: number | '') {
    setVendorId(id);
    setBoxesByPart(kosongkanJumlah(vendors.find((item) => item.id === id)?.parts ?? []));
    setError(null);
  }

  function ubahJumlah(vendorPartId: number, boxes: string) {
    setBoxesByPart((old) => ({ ...old, [vendorPartId]: boxes }));
  }

  async function simpan() {
    if (!poReady || poError) { setError(poError ?? 'Tunggu pemeriksaan PO staging selesai.'); return; }
    setError(null);
    if (!vendor) {
      setError('Pilih supplier.');
      return;
    }
    if (masalahMaster.length > 0) {
      setError(masalahMaster[0]!);
      return;
    }

    const cacat = vendor.parts.findIndex(
      (part) =>
        boxesByPart[part.id]?.trim() !== '' &&
        (!Number.isInteger(Number(boxesByPart[part.id])) || Number(boxesByPart[part.id]) < 0),
    );
    if (cacat >= 0) {
      setError(`${vendor.parts[cacat]!.partNo}: jumlah box harus bilangan bulat, minimal 0.`);
      return;
    }

    const isi = vendor.parts
      .map((part) => ({
        vendorPartId: part.id,
        boxes: Number(boxesByPart[part.id] || 0),
      }))
      .filter((line) => line.boxes > 0);
    if (isi.length === 0) {
      setError('Isi jumlah box minimal 1 pada komponen yang ingin diorder.');
      return;
    }
    if (partDipilihBermasalah.length > 0) {
      setError(
        `${partDipilihBermasalah[0]!.partNo}: PO aktif tidak tersedia atau sisa qty PO tidak cukup.`,
      );
      return;
    }

    setSibuk(true);
    const res = await issueManualAction({
      vendorId: Number(vendorId),
      deliveryDate,
      lines: isi,
      note: note.trim() || undefined,
    });
    if ('error' in res) {
      setSibuk(false);
      setError(res.error);
      return;
    }
    feedback.success(
      'Order Sheet berhasil diterbitkan',
      `${res.picklistNo} · ${res.lineCount} part · ${res.kanbanCount} kanban`,
    );
    // Tombol sengaja tetap terkunci sampai halaman detail terbuka: klik kedua
    // pada jaringan lambat menerbitkan picklist kedua yang tidak bisa dihapus.
    router.push(`/picklist/${res.publicId}`);
  }

  if (vendors.length === 0) {
    return (
      <p className="px-6 py-10 text-center text-[14px] text-ink-muted">
        Belum ada supplier aktif. Isi master supplier dan part supplier lebih dulu.
      </p>
    );
  }

  return (
    <div className="px-6 py-5">
      <div className="grid gap-5 sm:grid-cols-3">
        <div>
          <label htmlFor="vendor" className={LABEL}>
            Supplier<span className="ml-1 text-ng">*</span>
          </label>
          <SelectSearch
            id="vendor"
            value={vendorId}
            required
            placeholder="Pilih supplier"
            onValueChange={(value) => gantiVendor(value === '' ? '' : Number(value))}
            options={vendors.map((vendor) => ({ value: vendor.id, label: vendor.name }))}
          />
        </div>

        <div>
          <label htmlFor="kirim" className={LABEL}>
            Tanggal kirim<span className="ml-1 text-ng">*</span>
          </label>
          <input
            id="kirim"
            type="date"
            value={deliveryDate}
            onChange={(e) => setDeliveryDate(e.target.value)}
            className={INPUT}
          />
        </div>

        <div>
          <label htmlFor="cutoff" className={LABEL}>
            Jam datang
          </label>
          {/* Cutoff tanpa jam: satu jadwal per supplier, jadi tidak ada yang dipilih. */}
          <input
            id="cutoff"
            readOnly
            value={vendor?.cutoffs[0]?.arrivalTime.slice(0, 5) ?? '—'}
            className={INPUT}
          />
        </div>
      </div>

      {poBusy && <p role="status" className="mt-5 text-sm text-ink-muted">Memeriksa PO staging untuk tanggal kirim…</p>}
      {poError && <div role="alert" className="mt-5 rounded-2xl border border-ng/25 bg-ng/8 p-4 text-sm text-ng">{poError}
        <button type="button" onClick={() => setPoAttempt(value => value + 1)} className="ml-3 font-semibold underline">Periksa ulang PO</button></div>}
      {!poBusy && !poError && <div
        className={cn(
          'mt-5 flex items-start gap-3 rounded-2xl border px-4 py-3 text-[14px]',
          masalahMaster.length > 0
            ? 'border-ng/25 bg-ng/8 text-ng'
            : partTanpaPo.length > 0
              ? 'border-warn/35 bg-warn/10 text-warn'
              : 'border-ok/30 bg-ok/10 text-ok',
        )}
      >
        {masalahMaster.length > 0 || partTanpaPo.length > 0 ? (
          <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />
        ) : (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />
        )}
        <div>
          <p className="font-semibold">
            {masalahMaster.length > 0
              ? 'Supplier belum siap diorder'
              : partTanpaPo.length > 0
                ? `${partTanpaPo.length} part tanpa sisa PO bulan ini`
                : 'Supplier siap diorder'}
          </p>
          <p className="mt-0.5 opacity-85">
            {masalahMaster.length > 0
              ? masalahMaster.join(' ')
              : partTanpaPo.length > 0
                ? `Tanggal kirim ${deliveryDate} memakai PO bulan ${deliveryDate.slice(0, 7)}. Part tanpa PO atau yang PO-nya habis tetap diisi 0.`
                : 'Master supplier, cutoff, part supplier, dan PO sudah tersedia untuk tanggal kirim ini.'}
          </p>
        </div>
      </div>}

      <div className="mt-6">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <span className={LABEL}>
              Part dan jumlah box<span className="ml-1 text-ng">*</span>
            </span>
            <p className="text-[13px] text-ink-muted">
              Isi jumlah box yang dipesan. Biarkan 0 untuk part yang tidak ikut order.
            </p>
          </div>
          <span className="rounded-full border border-line bg-surface px-3 py-1.5 text-[12px] font-semibold text-ink-soft">
            {jumlahDipilih} part · {totalBox} box
          </span>
        </div>

        {vendor?.parts.length ? (
          <div className="scroll-slim max-h-[520px] overflow-auto rounded-2xl border border-line">
            <table className="w-full min-w-[880px] border-collapse text-left text-[14px]">
              <thead className="sticky top-0 z-10 bg-card">
                <tr className="border-b border-line text-[11px] font-semibold uppercase tracking-[0.09em] text-ink-muted">
                  <th scope="col" className="w-[38%] px-5 py-3">
                    Part
                  </th>
                  <th scope="col" className="w-[14%] px-4 py-3">
                    Back no
                  </th>
                  <th scope="col" className="w-[14%] px-4 py-3 text-right">
                    Isi per box
                  </th>
                  <th scope="col" className="w-[18%] px-4 py-3">
                    Kesiapan
                  </th>
                  <th scope="col" className="w-[16%] px-5 py-3 text-right">
                    Qty order
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {vendor.parts.map((part) => {
                  const dipilih = Number(boxesByPart[part.id] ?? 0) > 0;
                  const po = poTersedia(part, deliveryDate);
                  const pcsDipilih = (Number(boxesByPart[part.id] ?? 0) || 0) * part.qtyPerBox;
                  const poCukup = po.sisa > 0 && pcsDipilih <= po.sisa;
                  return (
                    <tr
                      key={part.id}
                      className={
                        dipilih ? 'bg-accent/[0.06]' : 'transition-colors hover:bg-surface/70'
                      }
                    >
                      <td className="px-5 py-3">
                        <div className="font-semibold text-ink">{part.partNo}</div>
                        <div className="mt-0.5 text-[12px] text-ink-muted">{part.partName}</div>
                      </td>
                      <td className="px-4 py-3 font-mono text-[13px] font-semibold text-ink-soft">
                        {part.backNo}
                      </td>
                      <td className="px-4 py-3 text-right tabular text-ink-soft">
                        {part.usesKanban ? `${part.qtyPerBox} ${part.uom}` : 'Tanpa kanban'}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          title={po.nomor || undefined}
                          className={cn(
                            'inline-flex whitespace-nowrap rounded-full border px-2.5 py-1 text-[11px] font-semibold',
                            poCukup
                              ? 'border-ok/30 bg-ok/10 text-ok'
                              : 'border-warn/35 bg-warn/10 text-warn',
                          )}
                        >
                          {po.qtyPo <= 0
                            ? 'PO belum ada'
                            : po.sisa <= 0
                              ? `PO habis · 0 / ${po.qtyPo} ${part.uom}`
                              : pcsDipilih > po.sisa
                                ? `PO kurang · sisa ${po.sisa} ${part.uom}`
                                : `Sisa PO · ${po.sisa} / ${po.qtyPo} ${part.uom}`}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right">
                        <input
                          aria-label={`Qty order ${part.partNo} (${part.usesKanban ? 'box' : part.uom})`}
                          type="number"
                          inputMode="numeric"
                          min={0}
                          step={1}
                          value={boxesByPart[part.id] ?? '0'}
                          onFocus={(event) => event.currentTarget.select()}
                          onChange={(event) => ubahJumlah(part.id, event.target.value)}
                          className="h-10 w-28 rounded-xl border border-line bg-surface px-3 text-right text-[15px] font-semibold tabular outline-none transition-colors focus:border-accent focus:bg-card"
                        />
                        <div className="mt-1 text-xs text-ink-muted">{part.usesKanban ? 'box' : part.uom}</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-2xl border border-dashed border-line px-5 py-8 text-center text-[14px] text-ink-muted">
            Supplier ini belum memiliki part supplier aktif. Lengkapi master Part Supplier terlebih
            dahulu.
          </p>
        )}
      </div>

      <div className="mt-6">
        <label htmlFor="catatan" className={LABEL}>
          Catatan untuk supplier
        </label>
        <input
          id="catatan"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={255}
          placeholder="Opsional, mis. alasan order tambahan"
          className={INPUT}
        />
      </div>

      {error ? (
        <p
          role="alert"
          className="mt-5 flex items-start gap-2 rounded-2xl border border-ng/25 bg-ng/8 px-4 py-3 text-[14px] text-ng"
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />
          {error}
        </p>
      ) : null}

      <div className="mt-6 flex items-center gap-3">
        <button
          type="button"
          onClick={() => void simpan()}
          disabled={sibuk || poBusy || !poReady || Boolean(poError) || masalahMaster.length > 0 || partDipilihBermasalah.length > 0}
          className="inline-flex h-11 items-center gap-2 rounded-full bg-accent px-6 text-[14px] font-semibold text-white transition-colors hover:bg-accent-soft disabled:opacity-60"
        >
          {sibuk ? (
            <>
              <Loader2 className="size-4 animate-spin" strokeWidth={2} aria-hidden />
              Sedang menerbitkan…
            </>
          ) : (
            'Terbitkan Order Sheet'
          )}
        </button>
        <button
          type="button"
          onClick={() => router.push('/picklist')}
          className="h-11 rounded-full px-5 text-[14px] font-semibold text-ink-soft transition-colors hover:bg-surface hover:text-ink"
        >
          Batal
        </button>
      </div>
    </div>
  );
}
