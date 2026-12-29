'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { motion, AnimatePresence } from 'motion/react';
import {
  ScanLine,
  CheckCircle2,
  XCircle,
  CopyX,
  Volume2,
  VolumeX,
  Keyboard,
  KeyboardOff,
} from 'lucide-react';
import { scanReceiptAction, type ScanOutcome } from '@/app/(app)/receiving/actions';
import type { ReceiptDetail } from '@/lib/queries';
import { jam } from '@/components/picklist/status';
import { StationBar } from './station-bar';
import { CloseSession } from './close-session';
import { ManualReceiptLines } from './manual-receipt-lines';
import { useScanSound } from './use-scan-sound';
import { usePreferences } from '../shell/preferences-provider';
import { springSoft } from '../motion/transitions';
import { IconButton } from '../ui/icon-button';
import { cn } from '../ui/cn';

type Line = ReceiptDetail['lines'][number];

function scanQuantity(lines: Line[]) {
  const totals = new Map<string, { scanned: number; target: number }>();
  for (const line of lines) {
    const unit = line.uom.trim().toUpperCase();
    const label = unit === 'PC' || unit === 'PCS' ? 'pcs' : unit;
    const qty = totals.get(label) ?? { scanned: 0, target: 0 };
    qty.scanned += line.boxScanned * line.qtyPerBox;
    qty.target += (line.boxShipped ?? line.boxOrdered) * line.qtyPerBox;
    totals.set(label, qty);
  }
  return Array.from(totals, ([unit, qty]) =>
    qty.scanned.toLocaleString('id-ID') + ' / ' + qty.target.toLocaleString('id-ID') + ' ' + unit
  ).join(' · ');
}

/**
 * Layar stasiun receiving (PRD §10.4, F-35–F-38), disusun untuk scanner
 * handheld dulu.
 *
 * Di layar 6 inci portrait urutannya: hasil scan besar, lalu kotak input, lalu
 * daftar line yang menggulir sendiri — hasil dan input selalu terlihat tanpa
 * menggulir. Mulai `xl` tata letaknya kembali ke tiga kolom ScanStation
 * Avicenna (input kiri, hasil tengah, line kanan) untuk monitor gudang.
 *
 * Tiga hal yang menentukan layar ini berguna atau tidak:
 *  1. Fokus HARUS selalu kembali ke input. Scanner mengetik lalu menekan
 *     Enter; kalau fokus lepas, scan berikutnya hilang tanpa jejak.
 *  2. Keyboard virtual tidak boleh menutupi layar: `inputMode="none"` menahan
 *     keyboard Android saat scanner hardware menembak ke input yang fokus;
 *     tombol "ketik manual" membukanya bila kartu tidak terbaca.
 *  3. Hasilnya harus terdengar, karena operator sering tidak menatap layar.
 */
export function ReceivingStation({
  session,
  userName,
  npk,
  canInputManual,
  canScan,
  canClose,
}: {
  session: ReceiptDetail;
  userName: string;
  npk: string;
  canInputManual: boolean;
  canScan: boolean;
  canClose: boolean;
}) {
  const [code, setCode] = useState('');
  const [result, setResult] = useState<ScanOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>(session.lines);
  // Kode unik yang ditolak, sama seperti TT_SCAN_EVENT (satu kode sekali per sesi),
  // diawali dari DB supaya tidak kembali ke 0 saat halaman dimuat ulang (F-39).
  const [rejectedCodes, setRejectedCodes] = useState(() => new Set(session.rejectedCodes));
  const rejected = rejectedCodes.size;
  const [busy, setBusy] = useState(false);
  const [closing, setClosing] = useState(false);
  const [manual, setManual] = useState(false);
  const [manualPending, setManualPending] = useState(false);
  const router = useRouter();

  // Diawali dari preferensi tersimpan, lalu masih bisa dimatikan sesaat dari
  // layar ini tanpa mengubah pengaturan perangkat.
  const { prefs } = usePreferences();
  const [soundOn, setSoundOn] = useState(prefs.scanSound);

  /*
   * Preferensi tersimpan baru terbaca setelah komponen terpasang — membaca
   * localStorage saat render akan membuat hasil render server dan klien
   * berbeda. Nilai awal useState karena itu selalu bawaan, dan efek inilah
   * yang menyusulkan pilihan yang sebenarnya.
   */
  useEffect(() => {
    setSoundOn(prefs.scanSound);
  }, [prefs.scanSound]);

  const inputRef = useRef<HTMLInputElement>(null);
  const sound = useScanSound(soundOn);
  const seq = useRef(0);
  /** Tembakan yang datang saat scan sebelumnya masih diproses, dikirim berurutan. */
  const pending = useRef<string[]>([]);
  const draining = useRef(false);

  /** Mengembalikan fokus ke input — dipanggil setelah setiap kejadian apa pun. */
  const focusInput = useCallback(() => {
    if (closing) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [closing]);

  useEffect(() => {
    focusInput();
  }, [focusInput]);

  /*
   * Kembalikan fokus setiap kali proses pengiriman selesai — SETELAH render,
   * ketika input sudah siap. Input juga sengaja tidak pernah di-disable:
   * elemen yang dinonaktifkan kehilangan fokus, dan scan berikutnya hilang.
   */
  useEffect(() => {
    if (!busy) focusInput();
  }, [busy, focusInput]);

  // Sentuhan di mana pun pada layar mengembalikan fokus. Operator sering tidak
  // sengaja menyentuh area lain, dan tanpa ini scan berikutnya hilang diam-diam.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('button') || target.closest('input') || target.closest('textarea')) return;
      if (target.closest('[role="dialog"]')) return;
      // Ditunda satu tick agar tidak berebut dengan fokus bawaan browser.
      setTimeout(focusInput, 0);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [focusInput]);

  /*
   * Input dikosongkan seketika dan tembakan masuk antrean. Dulu tembakan kedua
   * diabaikan selama scan pertama belum dijawab, lalu ikut terhapus saat input
   * dikosongkan — box hilang tanpa bunyi bila operator menembak beruntun.
   */
  function submit(raw: string) {
    const value = raw.trim();
    setCode('');
    if (!value || closing) return;
    pending.current.push(value);
    void drain();
  }

  async function drain() {
    if (draining.current) return;
    draining.current = true;
    setBusy(true);
    try {
      while (pending.current.length > 0) await send(pending.current.shift()!);
    } catch {
      // Server tidak terjangkau: antrean dilepas supaya layar tidak macet.
      pending.current = [];
      setResult(null);
      setError('Koneksi terputus. Scan ulang kanban yang belum masuk.');
      sound.reject();
    } finally {
      draining.current = false;
      setBusy(false);
    }
  }

  async function send(value: string) {
    setError(null);
    seq.current += 1;

    const res = await scanReceiptAction({
      receiptId: session.publicId,
      code: value,
      // Kunci per scan untuk mencocokkan balasan; dedupe sesungguhnya ada di
      // API (receiptId:kode, F-38) sehingga kiriman ulang tidak menggandakan.
      clientRef: `${session.id}-${Date.now()}-${seq.current}`,
    });

    if ('error' in res) {
      setError(res.error);
      setResult(null);
      sound.reject();
      return;
    }

    setResult(res);
    if (res.line) {
      const l = res.line;
      setLines((prev) => prev.map((x) => (x.id === l.id ? { ...x, boxScanned: l.boxScanned } : x)));
    }
    if (res.result === 'OK') sound.ok();
    else sound.reject();
    if (res.result === 'REJECTED') setRejectedCodes((old) => (old.has(value) ? old : new Set(old).add(value)));
  }

  const scannedLine = result?.result === 'OK' ? lines.find(l => l.id === result.line?.id) : undefined;
  const scanLines = lines.filter((line) => line.usesKanban);
  const manualLines = lines.filter((line) => !line.usesKanban);
  const totalTarget = scanLines.reduce((n, l) => n + (l.boxShipped ?? l.boxOrdered), 0);
  const totalScanned = scanLines.reduce((n, l) => n + l.boxScanned, 0);
  const selesai = totalTarget > 0 && scanLines.every((l) => l.boxScanned >= (l.boxShipped ?? l.boxOrdered));
  const manualForm = manualLines.length > 0 ? (
    <ManualReceiptLines receiptId={session.publicId} lines={manualLines} canEdit={canInputManual}
      onPendingChange={setManualPending}
      onSaved={(id, qty) => setLines((old) => old.map((line) => line.id === id ? { ...line, manualQty: qty } : line))} />
  ) : null;
  const closeDisabled = busy || !canClose || manualPending || manualLines.some((line) => line.manualQty === null);
  const closeDialog = closing ? <CloseSession receiptId={session.publicId} lines={lines} rejected={rejected}
    onCancel={() => setClosing(false)} onClosed={() => router.push(`/receiving/${session.publicId}/ringkasan`)} /> : null;

  if (!canScan || scanLines.length === 0) {
    return (
      <div className="min-h-dvh">
        <StationBar picklistNo={session.picklistNo} revision={session.revision} vendorName={session.vendorName}
          arrivalTime={jam(session.arrivalTime)} receiptNo={session.receiptNo} userName={userName} npk={npk}
          onClose={() => setClosing(true)} closeDisabled={closeDisabled} />
        <main className="mx-auto max-w-3xl space-y-5 p-4 sm:p-6">
          {manualForm && <div className="rounded-card border border-line bg-card">{manualForm}</div>}
          {scanLines.length > 0 && <section className="rounded-card border border-line bg-card p-5">
            <h2 className="font-bold">Part dengan kanban</h2>
            <p className="mt-1 text-sm text-ink-muted">Scan dilakukan oleh petugas gudang.</p>
            {scanLines.map((line) => <p key={line.id} className="mt-3 text-sm">{line.partNo} · {line.boxScanned} / {line.boxShipped ?? line.boxOrdered} kanban<span className="block text-xs text-ink-muted">{scanQuantity([line])}</span></p>)}
          </section>}
          {manualLines.some((line) => line.manualQty === null) && <p className="text-sm text-warn">Penerimaan dapat ditutup setelah PPIC mengisi seluruh qty tanpa kanban.</p>}
        </main>
        {closeDialog}
      </div>
    );
  }

  const tone = error
    ? 'bad'
    : !result
      ? 'idle'
      : result.result === 'OK'
        ? 'ok'
        : result.result === 'DUPLICATE'
          ? 'dup'
          : 'bad';

  return (
    <div className="flex h-dvh flex-col @[1280px]:h-auto @[1280px]:min-h-screen">
      <StationBar
        picklistNo={session.picklistNo}
        revision={session.revision}
        vendorName={session.vendorName}
        arrivalTime={jam(session.arrivalTime)}
        receiptNo={session.receiptNo}
        userName={userName}
        npk={npk}
        onClose={() => setClosing(true)}
        closeDisabled={closeDisabled}
      />

      {/*
       * Handheld: kolom tunggal dengan tinggi layar; hasil dan input tetap
       * terlihat, hanya daftar line yang menggulir. Mulai @[1280px]: tiga kolom.
       */}
      <main className="flex min-h-0 flex-1 flex-col gap-3 p-3 @[1280px]:grid @[1280px]:grid-cols-[minmax(0,320px)_minmax(0,1fr)_minmax(0,460px)] @[1280px]:gap-5 @[1280px]:p-6">
        {/* ── Input ─────────────────────────────────────────────────────── */}
        <section className="order-2 shrink-0 rounded-card border border-line bg-card p-3 @[1280px]:order-1 @[1280px]:p-5">
          <h2 className="hidden text-[12px] font-semibold uppercase tracking-wide text-ink-muted @[1280px]:block">
            Scan kanban
          </h2>
          <p className="mt-2 hidden text-[13px] leading-snug text-ink-muted @[1280px]:block">
            Arahkan QR di kartu kanban ke scanner. Hasilnya muncul besar di sebelah kanan.
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit(code);
            }}
            className="flex items-center gap-2 @[1280px]:mt-4 @[1280px]:block"
          >
            <input
              ref={inputRef}
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
              // Sebagian scanner mengakhiri tembakan dengan Tab, bukan Enter.
              onKeyDown={(e) => {
                if (e.key === 'Tab') {
                  e.preventDefault();
                  void submit(code);
                }
              }}
              // Scanner hardware menembak ke input yang fokus; keyboard virtual
              // hanya perlu muncul saat operator memilih mengetik sendiri.
              inputMode={manual ? 'text' : 'none'}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-label="QR kanban"
              placeholder={manual ? 'Ketik kode kanban' : 'Siap — tembak QR kanban'}
              className="tabular h-12 min-w-0 flex-1 rounded-2xl border-2 border-line bg-field px-4 text-[17px] font-semibold outline-none transition-colors duration-200 placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-muted focus:border-ink focus:bg-card @[1280px]:h-14 @[1280px]:w-full @[1280px]:text-[18px] @[1280px]:placeholder:text-[15px]"
            />
            <div className="flex shrink-0 items-center gap-2 @[1280px]:mt-4">
              <IconButton
                icon={manual ? KeyboardOff : Keyboard}
                label={manual ? 'Kembali ke mode scanner' : 'Ketik manual'}
                variant={manual ? 'solid' : 'outline'}
                onClick={() => {
                  setManual((v) => !v);
                  focusInput();
                }}
              />
              <IconButton
                icon={soundOn ? Volume2 : VolumeX}
                label={soundOn ? 'Matikan suara' : 'Nyalakan suara'}
                variant={soundOn ? 'outline' : 'ghost'}
                onClick={() => {
                  setSoundOn((v) => !v);
                  focusInput();
                }}
              />
            </div>
          </form>
        </section>

        {/* ── Status besar ──────────────────────────────────────────────── */}
        <section
          id="scan-status"
          aria-live="assertive"
          className={cn(
            'order-1 flex shrink-0 flex-col rounded-card border-2 transition-colors duration-300 @[1280px]:order-2 @[1280px]:min-h-[260px]',
            tone === 'idle' && 'border-line bg-card',
            tone === 'ok' && 'border-ok/30 bg-ok/8',
            tone === 'dup' && 'border-warn/30 bg-warn/8',
            tone === 'bad' && 'border-ng/30 bg-ng/8',
          )}
        >
          <div className="flex min-h-[176px] flex-1 items-center justify-center p-4 text-center @[640px]:min-h-[220px] @[1280px]:p-6">
            <AnimatePresence mode="wait">
              <motion.div
                key={`${result?.result ?? 'idle'}-${seq.current}`}
                initial={{ opacity: 0, scale: 0.94, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.98 }}
                transition={springSoft}
                className="flex flex-col items-center gap-2 @[1280px]:gap-3"
              >
                {error ? (
                  <>
                    <XCircle
                      className="size-10 text-ng @[1280px]:size-12"
                      strokeWidth={1.6}
                      aria-hidden
                    />
                    <div className="text-[24px] font-extrabold leading-tight text-ng @[1280px]:text-[26px]">
                      GAGAL KIRIM
                    </div>
                    <p className="max-w-md text-[15px] text-ink-soft">{error}</p>
                  </>
                ) : !result ? (
                  <>
                    <ScanLine
                      className="size-10 text-ink-muted @[1280px]:size-12"
                      strokeWidth={1.4}
                      aria-hidden
                    />
                    <div className="text-[22px] font-extrabold leading-tight text-ink-muted @[1280px]:text-[26px]">
                      MENUNGGU SCAN
                    </div>
                  </>
                ) : result.result === 'OK' ? (
                  <>
                    <CheckCircle2
                      className="size-10 text-ok @[1280px]:size-12"
                      strokeWidth={1.6}
                      aria-hidden
                    />
                    <div className="text-[36px] font-extrabold leading-none tracking-tight text-ok @[1280px]:text-[38px]">
                      OK
                    </div>
                    <div className="tabular text-[18px] font-bold @[1280px]:text-[20px]">
                      Serial kanban {result.kanbanSerial ?? '?'}
                    </div>
                    <div className="text-[15px] text-ink-soft">
                      <span className="font-extrabold text-ink">
                        {scannedLine?.backNo}
                      </span>{' '}
                      · {scannedLine?.partNo}
                    </div>
                    {scannedLine && (
                      <div className="tabular text-xs text-ink-muted">
                        +{scannedLine.qtyPerBox.toLocaleString('id-ID')} {scannedLine.uom} · {scanQuantity([scannedLine])}
                      </div>
                    )}
                    {result.autoShipped ? (
                      <div className="text-[13px] text-warn">
                        Diterima tanpa konfirmasi kirim supplier
                      </div>
                    ) : null}
                  </>
                ) : (
                  <>
                    {result.result === 'DUPLICATE' ? (
                      <CopyX
                        className="size-10 text-warn @[1280px]:size-12"
                        strokeWidth={1.6}
                        aria-hidden
                      />
                    ) : (
                      <XCircle
                        className="size-10 text-ng @[1280px]:size-12"
                        strokeWidth={1.6}
                        aria-hidden
                      />
                    )}
                    <div
                      className={cn(
                        'text-[28px] font-extrabold leading-none tracking-tight @[1280px]:text-[32px]',
                        result.result === 'DUPLICATE' ? 'text-warn' : 'text-ng',
                      )}
                    >
                      {result.result === 'DUPLICATE' ? 'SUDAH DISCAN' : 'DITOLAK'}
                    </div>
                    {result.kanbanSerial ? (
                      <div className="tabular text-[18px] font-bold">
                        Kanban {result.kanbanSerial}
                      </div>
                    ) : null}
                    <p className="max-w-md text-[15px] text-ink-soft">{result.message}</p>
                  </>
                )}
              </motion.div>
            </AnimatePresence>
          </div>

          {/* Progres scan menempel pada hasil: satu pandangan, dua jawaban. */}
          <div className="flex items-baseline justify-between border-t border-line/60 px-4 py-2.5 @[1280px]:px-6">
            <span className="text-[12px] font-semibold uppercase tracking-wide text-ink-muted">
              Progres scan
            </span>
            <span className="tabular text-right text-[15px] text-ink-muted">
              <span className={cn('text-[22px] font-extrabold', selesai ? 'text-ok' : 'text-ink')}>
                {totalScanned}
              </span>{' '}
              / {totalTarget} kanban
              {rejected > 0 ? <span className="text-ng"> · {rejected} ditolak</span> : null}
              <span className="block text-xs">{scanQuantity(scanLines)}</span>
            </span>
          </div>
        </section>

        {/* ── Line picklist ─────────────────────────────────────────────── */}
        <section className="order-3 flex min-h-0 flex-1 flex-col rounded-card border border-line bg-card @[1280px]:order-3">
          <header className="flex shrink-0 items-center justify-between border-b border-line px-4 py-3 @[1280px]:px-5 @[1280px]:py-4">
            <h2 className="text-[15px] font-bold">Line Order Sheet</h2>
            <span className="text-[13px] text-ink-muted">{lines.length} part</span>
          </header>
          <div className="scroll-slim min-h-0 flex-1 overflow-y-auto">
          {manualForm}
          <ul className="divide-y divide-line">
            {scanLines.map((l) => {
              const target = l.boxShipped ?? l.boxOrdered;
              const done = target > 0 && l.boxScanned >= target;
              const pct = target > 0 ? Math.min(100, (l.boxScanned / target) * 100) : 0;
              const aktif = result?.result !== 'REJECTED' && result?.line?.id === l.id;
              return (
                <li
                  key={l.id}
                  className={cn(
                    'flex items-center gap-3 px-4 py-3 transition-colors duration-500 @[1280px]:px-5',
                    aktif && 'bg-ok/8',
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline gap-2">
                      <span className="text-[20px] font-extrabold leading-none tracking-tight">
                        {l.backNo}
                      </span>
                      <span className="tabular truncate text-[13px] font-semibold text-ink-soft">
                        {l.partNo}
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-[13px] text-ink-muted">{l.partName}</div>
                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-surface">
                      <div
                        className={cn(
                          'h-full rounded-full transition-[width] duration-500',
                          done ? 'bg-ok' : 'bg-accent',
                        )}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                  <div className="tabular shrink-0 text-right">
                    <span
                      className={cn(
                        'text-[26px] font-extrabold leading-none',
                        done ? 'text-ok' : 'text-ink',
                      )}
                    >
                      {l.boxScanned}
                    </span>
                    <span className="text-[15px] text-ink-muted"> / {target}</span>
                    <div className="mt-1 text-xs text-ink-muted">{scanQuantity([l])}</div>
                    {target !== l.boxOrdered ? (
                      <div className="mt-1 text-[12px] text-ink-muted">{target === 0 ? 'Tidak dikirim' : 'Order awal ' + l.boxOrdered + ' kanban'}</div>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
          </div>
        </section>
      </main>

      {closeDialog}
    </div>
  );
}
