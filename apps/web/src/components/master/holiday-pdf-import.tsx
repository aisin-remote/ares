'use client';

import { useEffect, useRef, useState, useTransition } from 'react';
import { AlertCircle, Loader2, Plus, Save } from 'lucide-react';
import { pdfJpegs, readWorkCalendar, type CalendarDay, type CalendarMark, type WorkCalendar } from '@ares/domain';
import { saveHolidaysAction } from '@/app/(app)/master/actions';
import { Button } from '../ui/button';
import { CardDivider } from '../ui/card';
import { Chip } from '../ui/chip';
import { useFeedback } from '../ui/feedback-provider';
import { Table, Td, Th, Tr } from '../ui/table';

type SavedHoliday = { date: string; name: string; isActive: boolean };
type Row = { key: string; checked: boolean; date: string; name: string; mark?: CalendarMark; box?: CalendarDay['box'] };
type Scan = { url: string; width: number; height: number; calendar: WorkCalendar };

const MAX_FILE = 20 * 1024 * 1024;
const MARK_LABEL: Record<CalendarMark, string> = {
  NATIONAL: 'Kotak merah', JOINT: 'Kotak hijau', SHIFT: 'Kotak setengah biru', SYMBOL: 'Diberi bingkai',
};
const INPUT = 'h-10 w-full rounded-2xl border border-line bg-field px-3 text-[14px] outline-none transition-colors duration-200 focus:border-line-strong disabled:opacity-50';
const weekday = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', weekday: 'long' });
const longDate = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });
const isSure = (mark?: CalendarMark) => mark === 'NATIONAL' || mark === 'JOINT';

/**
 * Baca file di browser: file-nya tidak dikirim ke mana pun, yang disimpan hanya
 * tanggal yang sudah diperiksa (F-05).
 * ponytail: PDF dibaca lewat gambar JPEG di dalamnya, cukup untuk hasil scan.
 * PDF yang bukan scan diarahkan ke gambar JPG/PNG; pakai pdfjs bila sering terjadi.
 */
async function scanFile(file: File): Promise<Scan> {
  if (file.size > MAX_FILE) throw new Error('File terlalu besar. Maksimal 20 MB.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const isPdf = String.fromCharCode(...bytes.subarray(0, 4)) === '%PDF';
  const sources = isPdf ? pdfJpegs(bytes).slice(0, 5).map((jpeg) => new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' })) : [file];
  const thisYear = new Date().getFullYear();
  const years = Array.from({ length: 6 }, (_, index) => thisYear - 1 + index);
  let opened = false;
  for (const source of sources) {
    const bitmap = await createImageBitmap(source).catch(() => null);
    if (!bitmap) continue;
    opened = true;
    const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
    // Kertas bisa masuk mesin scan menyamping atau terbalik.
    for (const turn of [0, 1, 3, 2]) {
      const canvas = document.createElement('canvas');
      const w = Math.round(bitmap.width * scale);
      const h = Math.round(bitmap.height * scale);
      canvas.width = turn % 2 ? h : w;
      canvas.height = turn % 2 ? w : h;
      const context = canvas.getContext('2d', { willReadFrequently: true })!;
      context.translate(canvas.width / 2, canvas.height / 2);
      context.rotate((turn * Math.PI) / 2);
      context.drawImage(bitmap, -w / 2, -h / 2, w, h);
      const { width, height } = canvas;
      const calendar = readWorkCalendar(context.getImageData(0, 0, width, height), years);
      if (!calendar) continue;
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
      if (blob) return { url: URL.createObjectURL(blob), width, height, calendar };
    }
  }
  if (!opened) throw new Error(isPdf
    ? 'Isi PDF ini tidak bisa dibaca. Simpan halamannya jadi gambar JPG atau PNG, lalu upload gambarnya.'
    : 'File ini tidak bisa dibuka. Pakai PDF, JPG, atau PNG.');
  throw new Error('Kalender tidak terbaca. Pakai scan berwarna yang memuat 12 bulan penuh dan tidak terpotong.');
}

/** Isi kartu Kalender Libur selama satu file kalender kerja diperiksa: baca → periksa → simpan. */
export function HolidayPdfImport({ file, saved, onSaved, onClose }: {
  file: File; saved: SavedHoliday[]; onSaved: (year: number) => void; onClose: () => void;
}) {
  const [scan, setScan] = useState<Scan | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const nextKey = useRef(0);
  const feedback = useFeedback();
  const savedByDate = new Map(saved.map((row) => [row.date, row]));

  useEffect(() => () => { if (scan) URL.revokeObjectURL(scan.url); }, [scan]);

  useEffect(() => {
    let left = false;
    scanFile(file).then((result) => {
      if (left) return URL.revokeObjectURL(result.url);
      setScan(result);
      setRows(result.calendar.days.map(({ date, name, mark, box }) => {
        // Yang pernah disimpan menang: nama hasil koreksi dan tanggal yang
        // sengaja dinonaktifkan tidak berubah hanya karena file diupload lagi.
        const before = savedByDate.get(date);
        return { key: date, checked: before ? before.isActive : isSure(mark), date, name: before?.name ?? name, mark, box };
      }));
    }).catch((cause: unknown) => {
      if (!left) setError(cause instanceof Error ? cause.message : 'File tidak bisa dibaca.');
    });
    return () => { left = true; };
    // Dibaca sekali per file; data tersimpan yang berubah sesudahnya tidak boleh menimpa koreksi di layar.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  const change = (key: string, patch: Partial<Row>) => {
    setError(null);
    setRows((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };
  const chosen = rows.filter((row) => row.checked);

  function save() {
    if (chosen.some((row) => !row.date)) return setError('Ada tanggal yang belum diisi.');
    const unnamed = chosen.find((row) => !row.name.trim());
    if (unnamed) return setError(`Isi keterangan untuk ${dateLabel(unnamed.date)}.`);
    const twice = chosen.find((row, index) => chosen.findIndex((other) => other.date === row.date) !== index);
    if (twice) return setError(`${dateLabel(twice.date)} ada dua kali. Hapus centang salah satunya.`);
    setError(null);
    startSaving(async () => {
      const result = await saveHolidaysAction(chosen.map(({ date, name }) => ({ date, name: name.trim() })));
      if ('error' in result) return setError(result.error);
      feedback.success('Kalender libur tersimpan', `${result.created} baru · ${result.updated} diubah · ${result.unchanged} tidak berubah`);
      if (scan) onSaved(scan.calendar.year);
    });
  }

  const count = (test: (row: Row) => boolean) => rows.filter(test).length;
  const doubtful = rows.filter((row) => row.mark && !isSure(row.mark));
  const sure = rows.filter((row) => !row.mark || isSure(row.mark));
  const missing = scan ? saved.filter((row) => row.isActive && row.date.startsWith(`${scan.calendar.year}-`) && !rows.some((other) => other.date === row.date)) : [];

  const line = (row: Row) => {
    const before = savedByDate.get(row.date);
    const status = !row.checked ? (before && !before.isActive ? 'Nonaktif' : before ? 'Tetap tersimpan' : 'Tidak disimpan')
      : !before ? 'Baru' : !before.isActive ? 'Diaktifkan lagi' : before.name === row.name.trim() ? 'Sudah ada' : 'Nama diubah';
    const label = row.date ? dateLabel(row.date) : 'tanggal baru';
    return (
      <Tr key={row.key}>
        <Td className="w-px pr-0">
          <input type="checkbox" checked={row.checked} disabled={saving} aria-label={`Simpan ${label}`}
            onChange={(event) => change(row.key, { checked: event.target.checked })} className="block size-5 accent-accent" />
        </Td>
        <Td className="w-px whitespace-nowrap">
          {scan && row.box ? (
            <span className="flex items-center gap-3">
              <svg role="img" aria-label={`Potongan kalender ${label}`} className="h-10 w-16 shrink-0 rounded-lg border border-line"
                viewBox={[(row.box.x - row.box.width * 0.15) * scan.width, (row.box.y - row.box.height * 0.15) * scan.height,
                  row.box.width * 1.3 * scan.width, row.box.height * 1.3 * scan.height].join(' ')}>
                <image href={scan.url} width={scan.width} height={scan.height} />
              </svg>
              {row.mark ? MARK_LABEL[row.mark] : null}
            </span>
          ) : 'Ditambah sendiri'}
        </Td>
        <Td className="min-w-48">
          <input type="date" value={row.date} disabled={saving} aria-label={`Tanggal ${label}`}
            onChange={(event) => change(row.key, { date: event.target.value })} className={INPUT} />
        </Td>
        <Td className="w-px whitespace-nowrap">{row.date ? weekday.format(Date.parse(row.date)) : '—'}</Td>
        <Td className="min-w-72">
          <input value={row.name} maxLength={128} disabled={saving} aria-label={`Keterangan ${label}`} placeholder="Isi keterangan"
            onChange={(event) => change(row.key, { name: event.target.value })} className={INPUT} />
        </Td>
        <Td className="w-px whitespace-nowrap">
          <span className={row.checked && status !== 'Sudah ada' ? 'font-semibold text-ok' : 'text-ink-muted'}>{status}</span>
        </Td>
      </Tr>
    );
  };
  const group = (title: string, hint: string, items: Row[]) => items.length ? (
    <>
      <tr><td colSpan={6} className="border-b border-line bg-surface px-6 py-3"><b>{title}</b> <span className="text-ink-muted">{hint}</span></td></tr>
      {items.map(line)}
    </>
  ) : null;

  return (
    <>
      {scan || error ? null : (
        <p role="status" className="flex items-center gap-2 px-6 py-10 text-[14px] text-ink-muted">
          <Loader2 className="size-4 animate-spin" strokeWidth={2} aria-hidden />Membaca kalender…
        </p>
      )}
      {scan ? (
        <>
          <div className="space-y-4 px-6 py-5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="mr-2 text-[17px] font-bold">Kalender {scan.calendar.year}</h3>
              <Chip label={String(count((row) => row.mark === 'NATIONAL'))} value="libur nasional" />
              <Chip label={String(count((row) => row.mark === 'JOINT'))} value="cuti bersama" />
              {doubtful.length ? <Chip label={String(doubtful.length)} value="perlu dicek" /> : null}
            </div>
            <p className="text-[14px] text-ink-muted">Cocokkan jumlahnya dengan catatan di kalender. Tanggal yang terbaca diberi garis di gambar.</p>
            <div className="scroll-slim overflow-x-auto rounded-2xl border border-line">
              <svg role="img" aria-label={`Hasil scan kalender ${scan.calendar.year}`} viewBox={`0 0 ${scan.width} ${scan.height}`} className="w-full min-w-[1000px]">
                <image href={scan.url} width={scan.width} height={scan.height} />
                {scan.calendar.days.map(({ date, mark, box }) => (
                  <rect key={date} x={box.x * scan.width} y={box.y * scan.height} width={box.width * scan.width} height={box.height * scan.height}
                    strokeWidth={scan.width / 600} strokeDasharray={isSure(mark) ? undefined : scan.width / 300}
                    className={isSure(mark) ? 'fill-none stroke-live' : 'fill-none stroke-warn'} />
                ))}
              </svg>
            </div>
            {missing.length ? (
              <p className="flex items-start gap-2 rounded-2xl border border-warn/30 bg-warn/8 px-4 py-3 text-[14px]">
                <AlertCircle className="mt-0.5 size-4 shrink-0 text-warn" strokeWidth={2} aria-hidden />
                <span>Sudah tersimpan, tapi tidak ada di kalender ini: {missing.map((row) => `${dateLabel(row.date)} (${row.name})`).join(', ')}. Nonaktifkan lewat tampilan Daftar kalau tidak libur.</span>
              </p>
            ) : null}
          </div>
          <Table>
            <thead><tr><Th><span className="sr-only">Simpan</span></Th><Th>Di kalender</Th><Th>Tanggal</Th><Th>Hari</Th><Th>Keterangan</Th><Th>Status</Th></tr></thead>
            <tbody>
              {group('Perlu dicek.', 'Tanda ini belum tentu libur. Centang kalau pabrik memang libur.', doubtful)}
              {group('Hari libur.', 'Keterangan diisi otomatis dan bisa diubah.', sure)}
            </tbody>
          </Table>
          <CardDivider />
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-5">
            <Button variant="outline" icon={Plus} disabled={saving}
              onClick={() => setRows((current) => [...current, { key: `baru-${nextKey.current++}`, checked: true, date: '', name: '' }])}>
              Tambah tanggal
            </Button>
            <div className="flex gap-3">
              <Button variant="ghost" onClick={onClose} disabled={saving}>Batal</Button>
              <Button icon={Save} onClick={save} disabled={saving || !chosen.length}>{saving ? 'Menyimpan…' : `Simpan ${chosen.length} tanggal`}</Button>
            </div>
          </div>
        </>
      ) : null}
      {error ? (
        <p role="alert" className="mx-6 my-5 flex items-start gap-2 rounded-2xl border border-ng/25 bg-ng/8 px-4 py-3 text-[14px] text-ng">
          <AlertCircle className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />{error}
        </p>
      ) : null}
      {error && !scan ? <Button variant="outline" onClick={onClose} className="mx-6 mb-5">Kembali</Button> : null}
    </>
  );
}

function dateLabel(date: string) {
  return longDate.format(Date.parse(date));
}
