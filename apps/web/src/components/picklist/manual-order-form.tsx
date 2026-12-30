'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertCircle, AlertTriangle, CheckCircle2, Loader2 } from 'lucide-react';
import { issueManualAction, loadOrderPoAction } from '@/app/(app)/picklist/actions';
import type { OrderOption, OrderPoWindow } from '@/lib/queries';
import { SelectSearch } from '@/components/ui/select-search';
import { cn } from '@/components/ui/cn';
import { useFeedback } from '@/components/ui/feedback-provider';
import { isPoValidForDelivery, orderQuantityLimit } from '@ares/domain';

const INPUT =
  'h-11 w-full rounded-2xl border border-line bg-field px-4 text-[15px] outline-none transition-colors duration-200 focus:border-line-strong focus:bg-card';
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
    adaItem: berlaku.length > 0,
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
  initialSupplierCode,
}: {
  vendors: OrderOption[];
  defaultDeliveryDate: string;
  initialSupplierCode?: string;
}) {
  const initialVendor = vendors.find(vendor => vendor.sapVendorNo === initialSupplierCode) ?? vendors[0];
  const [vendorKey, setVendorKey] = useState(initialVendor?.sapVendorNo ?? '');
  const [deliveryDate, setDeliveryDate] = useState(defaultDeliveryDate);
  const [note, setNote] = useState('');
  const [boxesByPart, setBoxesByPart] = useState<Record<number, string>>(() =>
    kosongkanJumlah(initialVendor?.parts ?? []),
  );
  const [error, setError] = useState<string | null>(null);
  const [sibuk, setSibuk] = useState(false);
  const [livePo, setLivePo] = useState<{ vendorId: number; date: string; po: Record<number, OrderPoWindow[]> } | null>(null);
  const [poError, setPoError] = useState<string | null>(null);
  const [poAttempt, setPoAttempt] = useState(0);
  const [poSelection, setPoSelection] = useState<{ vendorId: number; date: string; poNo: string } | null>(null);
  const router = useRouter();
  const feedback = useFeedback();

  const selectedVendor = vendors.find((v) => v.sapVendorNo === vendorKey);
  const vendorId = selectedVendor?.id ?? null;
  const poReady = vendorId !== null && livePo?.vendorId === vendorId && livePo.date === deliveryDate;
  const poBusy = Boolean(vendorId !== null && selectedVendor?.parts.length && deliveryDate && !poReady && !poError);
  const poNos = poReady ? [...new Set(Object.values(livePo.po).flat().map(row => row.sapPoNo))].sort() : [];
  const selectedPoNo = poReady && poSelection?.vendorId === vendorId && poSelection.date === deliveryDate && poNos.includes(poSelection.poNo)
    ? poSelection.poNo : poNos.length === 1 ? poNos[0]! : '';
  const vendor = selectedVendor && { ...selectedVendor, parts: selectedVendor.parts.map(part => ({ ...part, poWindows: poReady ? (livePo.po[part.id] ?? []).filter(po => po.sapPoNo === selectedPoNo) : [] })) };
  useEffect(() => {
    let cancelled = false;
    setPoError(null);
    setLivePo(null);
    if (vendorId === null || !selectedVendor?.parts.length || !deliveryDate) return;
    void loadOrderPoAction(vendorId, deliveryDate).then(result => {
      if (cancelled) return;
      if ('error' in result) setPoError(result.error ?? 'PO staging belum dapat dibaca.');
      else setLivePo({ vendorId, date: deliveryDate, po: result.po });
    }).catch(() => { if (!cancelled) setPoError('PO staging belum dapat dibaca. Coba kembali.'); });
    return () => { cancelled = true; };
  }, [vendorKey, vendorId, selectedVendor?.parts.length, deliveryDate, poAttempt]);
  const jumlahDipilih = (vendor?.parts ?? []).filter(
    (part) => Number(boxesByPart[part.id] ?? 0) > 0,
  ).length;
  const totalBox = (vendor?.parts ?? []).reduce(
    (total, part) => total + (part.usesKanban ? Math.max(0, Number(boxesByPart[part.id] ?? 0) || 0) : 0),
    0,
  );
  const masalahMaster = vendor?.setupIssues ?? [];
  const kendalaPo = (vendor?.parts ?? []).flatMap((part) => {
    const po = poTersedia(part, deliveryDate);
    if (orderQuantityLimit(po.sisa, part.qtyPerBox, part.usesKanban) > 0) return [];
    const alasan = !po.adaItem ? 'Tidak ada item PO aktif untuk tanggal kirim ini'
      : po.sisa <= 0 ? `Sisa PO habis (0 dari ${po.qtyPo} ${part.uom})`
      : !Number.isFinite(po.sisa) ? 'Sisa PO tidak valid'
      : part.usesKanban && (!Number.isSafeInteger(part.qtyPerBox) || part.qtyPerBox < 1)
        ? 'Qty per kanban belum valid'
        : `Sisa ${po.sisa} ${part.uom}, minimal ${part.usesKanban ? part.qtyPerBox : 1} ${part.uom}${part.usesKanban ? ' untuk 1 kanban' : ''}`;
    return [{ id: part.id, partNo: part.partNo, alasan }];
  });
  const invalidQuantity = (vendor?.parts ?? []).some(part => {
    const value = boxesByPart[part.id] ?? '';
    return value !== '' && (!Number.isSafeInteger(Number(value)) || Number(value) < 0);
  });
  const partDipilihBermasalah = (vendor?.parts ?? []).filter((part) => {
    const box = Math.max(0, Number(boxesByPart[part.id] ?? 0) || 0);
    return poReady && box > orderQuantityLimit(poTersedia(part, deliveryDate).sisa, part.qtyPerBox, part.usesKanban);
  });
  const unitTotals = new Map<string, number>();
  for (const part of vendor?.parts ?? []) {
    const qty = Number(boxesByPart[part.id] ?? 0);
    if (Number.isFinite(qty) && qty > 0) unitTotals.set(part.uom, (unitTotals.get(part.uom) ?? 0) + qty * part.qtyPerBox);
  }
  const qtySummary = [...unitTotals].map(([unit, qty]) => `${qty.toLocaleString('id-ID')} ${unit}`).join(' · ') || '0';

  function gantiVendor(key: string) {
    setVendorKey(key);
    setPoSelection(null);
    const selected = vendors.find(item => item.sapVendorNo === key);
    setDeliveryDate(selected?.suggestedDelivery?.deliveryDate ?? defaultDeliveryDate);
    setBoxesByPart(kosongkanJumlah(selected?.parts ?? []));
    setError(null);
  }

  function ubahJumlah(vendorPartId: number, boxes: string) {
    setBoxesByPart((old) => ({ ...old, [vendorPartId]: boxes }));
  }

  async function simpan() {
    if (!poReady || poError) { setError(poError ?? 'Tunggu pemeriksaan PO staging selesai.'); return; }
    if (!selectedPoNo) { setError('Pilih satu nomor PO untuk order ini.'); return; }
    setError(null);
    if (!vendor || vendor.id === null) {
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
      setError(`${vendor.parts[cacat]!.partNo}: jumlah pesanan harus bilangan bulat, minimal 0.`);
      return;
    }

    const isi = vendor.parts
      .map((part) => ({
        vendorPartId: part.id,
        boxes: Number(boxesByPart[part.id] || 0),
      }))
      .filter((line) => line.boxes > 0);
    if (isi.length === 0) {
      setError('Isi jumlah pesanan minimal 1 untuk part yang ingin diorder.');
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
      vendorId: vendor.id,
      deliveryDate,
      sapPoNo: selectedPoNo,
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
        Belum ada supplier aktif di staging SAP.
      </p>
    );
  }

  return (
    <div className="px-6 py-5">
      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        <div>
          <label htmlFor="vendor" className={LABEL}>
            Supplier<span className="ml-1 text-ng">*</span>
          </label>
          <SelectSearch
            id="vendor"
            value={vendorKey}
            required
            placeholder="Pilih supplier"
            onValueChange={gantiVendor}
            options={vendors.map((vendor) => ({ value: vendor.sapVendorNo,
              label: `${vendor.name} (${vendor.sapVendorNo})${vendor.setupIssues.length ? ' — Belum siap' : ''}` }))}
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
            onChange={(e) => { setPoSelection(null); setDeliveryDate(e.target.value); }}
            className={INPUT}
          />
          {vendor?.suggestedDelivery && <p className="mt-2 text-xs text-ink-muted">Saran jadwal: {vendor.suggestedDelivery.deliveryDate} · cutoff, lead time, dan kalender supplier.
            {deliveryDate !== vendor.suggestedDelivery.deliveryDate && <button type="button" onClick={() => { setPoSelection(null); setDeliveryDate(vendor.suggestedDelivery!.deliveryDate); }} className="ml-2 font-semibold underline">Pakai saran</button>}
          </p>}
        </div>

        <div>
          <label htmlFor="order-po" className={LABEL}>Nomor PO<span className="ml-1 text-ng">*</span></label>
          <SelectSearch id="order-po" value={selectedPoNo} required placeholder={poBusy ? 'Memeriksa PO…' : 'Pilih nomor PO'}
            disabled={!poReady || Boolean(poError) || sibuk || !poNos.length}
            options={poNos.map(no => ({ value: no, label: no }))}
            onValueChange={poNo => { if (vendorId !== null) { setPoSelection({ vendorId, date: deliveryDate, poNo }); setError(null); } }} />
          <p className="mt-2 text-xs text-ink-muted">Dipakai hanya untuk order ini. Order berikutnya dapat memakai PO berbeda.</p>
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
      {poReady && !poError && !poNos.length && <p role="status" className="mt-5 rounded-2xl border border-warn/35 bg-warn/10 p-4 text-sm text-warn">Belum ada PO aktif untuk part supplier dan tanggal kirim ini. Periksa PO Supplier atau ubah tanggal kirim.</p>}
      {poReady && !poError && !selectedPoNo && poNos.length > 1 && <p role="status" className="mt-5 rounded-2xl border border-warn/35 bg-warn/10 p-4 text-sm text-warn">Tersedia {poNos.length} PO. Pilih satu nomor PO untuk order ini agar qty dan sisanya ditampilkan.</p>}
      {poError && <div role="alert" className="mt-5 rounded-2xl border border-ng/25 bg-ng/8 p-4 text-sm text-ng">{poError}
        <button type="button" onClick={() => setPoAttempt(value => value + 1)} className="ml-3 font-semibold underline">Periksa ulang PO</button></div>}
      {(masalahMaster.length > 0 || (!poBusy && !poError && Boolean(selectedPoNo))) && <div
        role={masalahMaster.length > 0 ? 'status' : undefined}
        className={cn(
          'mt-5 flex items-start gap-3 rounded-2xl border px-4 py-3 text-[14px]',
          masalahMaster.length > 0
            ? 'border-ng/25 bg-ng/8 text-ng'
            : kendalaPo.length > 0
              ? 'border-warn/35 bg-warn/10 text-warn'
              : 'border-ok/30 bg-ok/10 text-ok',
        )}
      >
        {masalahMaster.length > 0 || kendalaPo.length > 0 ? (
          <AlertTriangle className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />
        ) : (
          <CheckCircle2 className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />
        )}
        <div>
          <p className="font-semibold">
            {masalahMaster.length > 0
              ? 'Supplier belum siap diorder'
              : kendalaPo.length > 0
                ? `PO ${selectedPoNo} · ${kendalaPo.length} part tidak bisa dipesan`
                : 'Supplier siap diorder'}
          </p>
          {masalahMaster.length > 0 ? <>
            <ul className="mt-2 list-disc space-y-1 pl-5">{masalahMaster.map(issue => <li key={issue}>{issue}</li>)}</ul>
            <div className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm font-semibold">
              <Link className="underline" href={`/suppliers/readiness/${encodeURIComponent(vendorKey)}?month=${deliveryDate.slice(0, 7)}`}>Lihat checklist kesiapan</Link>
              <Link className="underline" href={`/master/vendors?q=${encodeURIComponent(vendorKey)}`}>Supplier</Link>
              <Link className="underline" href="/settings/cutoff">Cutoff Supplier</Link>
              <Link className="underline" href={`/master/kanban?q=${encodeURIComponent(vendorKey)}`}>Kanban</Link>
              <Link className="underline" href={`/master/vendorParts?q=${encodeURIComponent(vendorKey)}`}>Part Supplier</Link>
            </div>
          </> : kendalaPo.length > 0 ? (
            <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto">
              {kendalaPo.map(({ id, partNo, alasan }) => (
                <li key={id}><strong>{partNo}</strong> — {alasan}</li>
              ))}
            </ul>
          ) : <p className="mt-0.5 opacity-85">
            Master supplier, cutoff, part supplier, dan PO sudah tersedia untuk tanggal kirim ini.
          </p>}
        </div>
      </div>}

      <div className="mt-6">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div>
            <span className={LABEL}>
              Part dan qty order<span className="ml-1 text-ng">*</span>
            </span>
            <p className="text-[13px] text-ink-muted">
              Isi jumlah kanban atau qty sesuai satuan part. Biarkan 0 jika tidak ikut order.
            </p>
          </div>
          <span className="rounded-full border border-line bg-surface px-3 py-1.5 text-[12px] font-semibold text-ink-soft">
            {jumlahDipilih} part · {totalBox} kanban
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
                    Isi per kanban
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
                  const maxQty = orderQuantityLimit(po.sisa, part.qtyPerBox, part.usesKanban);
                  const entered = Number(boxesByPart[part.id] ?? 0);
                  const invalid = !Number.isSafeInteger(entered) || entered < 0;
                  const overLimit = Boolean(selectedPoNo) && entered > maxQty;
                  const unit = part.usesKanban ? 'kanban' : part.uom;
                  const qtyError = invalid ? 'Isi angka bulat minimal 0.' : overLimit ? `Melebihi sisa PO. Maksimal ${maxQty.toLocaleString('id-ID')} ${unit}.` : null;
                  const pcsDipilih = (Number(boxesByPart[part.id] ?? 0) || 0) * part.qtyPerBox;
                  const poCukup = maxQty > 0 && !invalid && !overLimit;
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
                          {!selectedPoNo && poNos.length > 1 ? 'Pilih nomor PO dahulu' : !po.adaItem
                            ? 'Tidak ada di PO pilihan'
                            : po.sisa <= 0
                              ? `PO habis · 0 / ${po.qtyPo} ${part.uom}`
                              : maxQty === 0 ? kendalaPo.find(issue => issue.id === part.id)?.alasan
                              : pcsDipilih > po.sisa
                                ? `PO kurang · sisa ${po.sisa} ${part.uom}`
                                : `Sisa PO · ${po.sisa} / ${po.qtyPo} ${part.uom}`}
                        </span>
                      </td>
                      <td className="min-w-60 px-5 py-3 text-right">
                        <input
                          aria-label={`Qty order ${part.partNo} (${part.usesKanban ? 'kanban' : part.uom})`}
                          type="number"
                          inputMode="numeric"
                          min={0}
                          max={maxQty}
                          step={1}
                          aria-invalid={Boolean(qtyError)}
                          aria-describedby={`qty-help-${part.id}`}
                          disabled={!poReady || Boolean(poError) || maxQty <= 0 || sibuk}
                          value={boxesByPart[part.id] ?? '0'}
                          onFocus={(event) => event.currentTarget.select()}
                          onChange={(event) => ubahJumlah(part.id, event.target.value)}
                          className={cn('h-10 w-28 rounded-xl border bg-field px-3 text-right text-[15px] font-semibold tabular outline-none transition-colors focus:border-accent focus:bg-card disabled:opacity-50', qtyError ? 'border-ng' : 'border-line')}
                        />
                        <div id={`qty-help-${part.id}`} className="mt-2 text-xs leading-5 text-ink-muted">
                          {poReady && !selectedPoNo ? 'Pilih nomor PO untuk melihat sisa qty.' : poReady ? <><span className="block">Sisa PO {po.sisa.toLocaleString('id-ID')} {part.uom}{part.usesKanban ? ` · ${part.qtyPerBox.toLocaleString('id-ID')} ${part.uom}/kanban` : ''}</span><span className="block font-semibold text-ink-soft">Maksimal {maxQty.toLocaleString('id-ID')} {unit}</span></> : 'Menunggu pemeriksaan PO'}
                          {qtyError && <p role="alert" className="mt-1 text-ng">{qtyError}</p>}
                        </div>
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

      <section aria-label="Ringkasan order" className="sticky bottom-3 z-20 mt-6 rounded-2xl border border-line-strong bg-card p-4 shadow-lift">
        <div className="mb-3 grid grid-cols-2 gap-x-5 gap-y-2 border-b border-line pb-3 text-xs xl:grid-cols-4">
          <div><p className="text-ink-muted">Supplier</p><p className="mt-1 font-semibold">{vendor?.name ?? '—'} · {vendorKey}</p></div>
          <div><p className="text-ink-muted">Nomor PO</p><p className="mt-1 font-semibold">{poBusy ? 'Memeriksa…' : poError ? 'Belum terverifikasi' : selectedPoNo || 'Belum dipilih'}</p></div>
          <div><p className="text-ink-muted">Tanggal / jam datang</p><p className="mt-1 font-semibold">{deliveryDate || '—'} · {vendor?.cutoffs[0]?.arrivalTime.slice(0, 5) ?? '—'} WIB</p></div>
          <div><p className="text-ink-muted">Total dipilih</p><p className="mt-1 font-semibold">{jumlahDipilih} part · {totalBox.toLocaleString('id-ID')} kanban · {qtySummary}</p></div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void simpan()}
          disabled={sibuk || poBusy || !poReady || !selectedPoNo || Boolean(poError) || masalahMaster.length > 0 || invalidQuantity || jumlahDipilih === 0 || partDipilihBermasalah.length > 0}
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
        {partDipilihBermasalah.length > 0 && <p role="status" className="text-sm text-ng">Kurangi qty yang melebihi batas PO sebelum menerbitkan.</p>}
        </div>
      </section>
    </div>
  );
}
