/**
 * F-05: baca kalender kerja perusahaan dari hasil scan.
 *
 * Dokumennya satu gambar tanpa teks, jadi tanggal ditentukan dari POSISI kotak
 * berwarna: blok biru Sabtu–Minggu memberi letak tiap bulan, tahun dicari dari
 * pola kotak yang berisi angka. Daftar tertulis di samping kalender sengaja
 * tidak dipakai — pada kalender 2027 daftar itu salah menulis bulan Paskah.
 */
export interface CalendarImage {
  /** RGBA per piksel, seperti `ImageData`. */
  data: ArrayLike<number>;
  width: number;
  height: number;
}

/** NATIONAL = merah, JOINT = hijau, SHIFT = setengah biru, SYMBOL = diberi bingkai. */
export type CalendarMark = 'NATIONAL' | 'JOINT' | 'SHIFT' | 'SYMBOL';

export interface CalendarDay {
  date: string;
  mark: CalendarMark;
  /** Usulan keterangan; kosong bila tandanya belum tentu libur. */
  name: string;
  /** Letak kotak tanggal, dalam pecahan lebar/tinggi gambar. */
  box: { x: number; y: number; width: number; height: number };
}

export interface WorkCalendar {
  year: number;
  days: CalendarDay[];
}

interface Rect { x0: number; y0: number; x1: number; y1: number }

const DAY = 24 * 60 * 60 * 1000;
const isBlue = (r: number, g: number, b: number) => b > 150 && b - r > 20 && b >= g;
const isRed = (r: number, g: number, b: number) => r - g > 22 && r - b > 22;
const isGreen = (r: number, g: number, b: number) => g - r > 18 && g - b > 25;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1]!;

/** Isi JPEG di dalam PDF, terbesar dulu. Mesin scan menyimpan satu JPEG per halaman. */
export function pdfJpegs(bytes: Uint8Array): Uint8Array[] {
  const text = new TextDecoder('latin1').decode(bytes);
  const found: Uint8Array[] = [];
  for (const match of text.matchAll(/stream\r?\n(?=\xff\xd8\xff)/g)) {
    const start = match.index + match[0].length;
    const end = text.indexOf('endstream', start);
    if (end > start) found.push(bytes.subarray(start, end));
  }
  return found.sort((a, b) => b.length - a.length);
}

/** Blok biru Sabtu–Minggu (baris nama hari + 6 minggu) tiap bulan, urut baca. */
function weekendBlocks({ data, width, height }: CalendarImage): Rect[] {
  const step = Math.max(1, Math.round(Math.max(width, height) / 1200));
  const cols = Math.floor(width / step);
  const rows = Math.floor(height / step);
  const open = new Uint8Array(cols * rows);
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < step; dy++) for (let dx = 0; dx < step; dx++) {
      const i = ((y * step + dy) * width + x * step + dx) * 4;
      r += data[i]!; g += data[i + 1]!; b += data[i + 2]!;
    }
    const n = step * step;
    if (isBlue(r / n, g / n, b / n)) open[y * cols + x] = 1;
  }

  const blocks: Rect[] = [];
  for (let seed = 0; seed < open.length; seed++) {
    if (!open[seed]) continue;
    const perCol = new Map<number, number>();
    const perRow = new Map<number, number>();
    const stack = [seed];
    let area = 0;
    open[seed] = 0;
    while (stack.length) {
      const at = stack.pop()!;
      const x = at % cols;
      const y = (at - x) / cols;
      area++;
      perCol.set(x, (perCol.get(x) ?? 0) + 1);
      perRow.set(y, (perRow.get(y) ?? 0) + 1);
      for (const next of [x > 0 ? at - 1 : -1, x < cols - 1 ? at + 1 : -1, at - cols, at + cols])
        if (next >= 0 && open[next]) { open[next] = 0; stack.push(next); }
    }
    if (area < open.length / 5000) continue;
    // Segitiga "ganti shift" di kolom Jumat menempel ke blok ini; kolom yang
    // birunya cuma sebagian kecil tinggi blok bukan bagian Sabtu–Minggu.
    const edges = (counts: Map<number, number>) => {
      const limit = Math.max(...counts.values()) * 0.4;
      const kept = [...counts].filter(([, n]) => n >= limit).map(([at]) => at);
      return [Math.min(...kept) * step, (Math.max(...kept) + 1) * step] as const;
    };
    const [x0, x1] = edges(perCol);
    const [y0, y1] = edges(perRow);
    // Libur yang jatuh di Sabtu dan Minggu sekaligus memotong blok jadi dua.
    const above = blocks.find((block) => Math.abs(block.x0 - x0) + Math.abs(block.x1 - x1) < (x1 - x0) * 0.4 &&
      y0 >= block.y1 && y0 - block.y1 < (x1 - x0) * 0.5);
    if (above) above.y1 = y1;
    else blocks.push({ x0, y0, x1, y1 });
  }

  const months = blocks.filter(({ x0, y0, x1, y1 }) => {
    const ratio = (x1 - x0) / (y1 - y0);
    return ratio > 0.3 && ratio < 0.8;
  }).sort((a, b) => a.y0 - b.y0);
  const lines: Rect[][] = [];
  for (const block of months) {
    const line = lines.at(-1);
    if (line && block.y0 - line[0]!.y0 < (line[0]!.y1 - line[0]!.y0) / 2) line.push(block);
    else lines.push([block]);
  }
  return lines.flatMap((line) => line.sort((a, b) => a.x0 - b.x0));
}

/** Bagian piksel yang memenuhi syarat di dalam sepotong kotak (pecahan 0–1). */
function share(image: CalendarImage, cell: Rect, part: Rect, test: (r: number, g: number, b: number) => boolean): number {
  const { data, width, height } = image;
  const w = cell.x1 - cell.x0;
  const h = cell.y1 - cell.y0;
  let hit = 0, total = 0;
  for (let y = Math.max(0, Math.round(cell.y0 + part.y0 * h)); y < Math.min(height, cell.y0 + part.y1 * h); y++)
    for (let x = Math.max(0, Math.round(cell.x0 + part.x0 * w)); x < Math.min(width, cell.x0 + part.x1 * w); x++) {
      const i = (y * width + x) * 4;
      if (test(data[i]!, data[i + 1]!, data[i + 2]!)) hit++;
      total++;
    }
  return total ? hit / total : 0;
}

const INSIDE: Rect = { x0: 0.15, y0: 0.15, x1: 0.85, y1: 0.85 };

/** Ada angka di kotak: goresannya jelas lebih gelap daripada warna dasar kotak. */
function hasNumber(image: CalendarImage, cell: Rect): boolean {
  const greens: number[] = [];
  share(image, cell, INSIDE, (_r, g) => { greens.push(g); return false; });
  if (!greens.length) return false;
  const limit = median(greens) * 0.72;
  return greens.filter((g) => g < limit).length / greens.length > 0.03;
}

const FIXED: Record<string, string> = {
  '01-01': 'Tahun Baru Masehi', '05-01': 'Hari Buruh Internasional', '06-01': 'Hari Lahir Pancasila',
  '08-17': 'Proklamasi Kemerdekaan', '12-25': 'Kelahiran Yesus Kristus',
};
/** [bulan Hijriah, hari pertama, hari terakhir]; sidang isbat bisa selisih 1 hari dari Umm al-Qura. */
const HIJRI: [number, number, number, string][] = [
  [1, 1, 2, 'Tahun Baru Islam'], [3, 12, 13, 'Maulid Nabi Muhammad SAW'], [7, 27, 28, 'Isra Mikraj Nabi Muhammad SAW'],
  [10, 1, 3, 'Idul Fitri'], [12, 10, 11, 'Idul Adha'],
];

/**
 * Usulan nama untuk tanggal yang SUDAH ditandai merah di kalender — bukan
 * penentu libur. Pengguna memeriksa dan boleh mengubahnya di pratinjau.
 * ponytail: tulisan di scan tidak dibaca (perlu OCR); rumus Paskah berlaku sampai 2048.
 */
export function nationalHolidayName(date: string): string {
  const at = Date.parse(`${date}T00:00:00Z`);
  const year = Number(date.slice(0, 4));
  const fixed = FIXED[date.slice(5)];
  if (fixed) return fixed;

  const d = (19 * (year % 19) + 24) % 30;
  const easter = Date.UTC(year, 2, 22 + d + ((2 * (year % 4) + 4 * (year % 7) + 6 * d + 5) % 7));
  const afterEaster = (at - easter) / DAY;
  if (afterEaster === -2) return 'Wafat Yesus Kristus';
  if (afterEaster === 0) return 'Kebangkitan Yesus Kristus (Paskah)';
  if (afterEaster === 39) return 'Kenaikan Yesus Kristus';

  const inCalendar = (calendar: string, time: number) => {
    const parts = new Intl.DateTimeFormat(`en-u-ca-${calendar}`, { timeZone: 'UTC', month: 'numeric', day: 'numeric' }).formatToParts(time);
    const part = (type: string) => Number.parseInt(parts.find((item) => item.type === type)?.value ?? '', 10);
    return { month: part('month'), day: part('day') };
  };
  const hijri = inCalendar('islamic-umalqura', at);
  const islamic = HIJRI.find(([month, from, to]) => hijri.month === month && hijri.day >= from && hijri.day <= to);
  if (islamic) return islamic[3];

  if ([at, at + DAY].some((time) => { const { month, day } = inCalendar('chinese', time); return month === 1 && day === 1; }))
    return 'Tahun Baru Imlek';
  // Nyepi jatuh sesudah bulan mati Maret, Waisak saat purnama Mei.
  const lunar = inCalendar('chinese', at).day;
  const monthDay = date.slice(5);
  if (monthDay >= '03-01' && monthDay <= '04-05' && lunar <= 2) return 'Hari Suci Nyepi';
  if (monthDay >= '05-01' && monthDay <= '06-05' && lunar >= 14 && lunar <= 16) return 'Hari Raya Waisak';
  return 'Libur Nasional';
}

/**
 * Baca hari bertanda dari gambar kalender 12 bulan (Senin di kiri, Minggu di
 * kanan). `null` bila bentuknya tidak dikenali; lebih baik menolak daripada
 * memberi tanggal yang salah, karena libur menggeser cutoff (6.2).
 *
 * `years` = tahun yang mungkin; paling banyak 6 tahun berurutan karena susunan
 * harinya berulang sesudah itu.
 */
export function readWorkCalendar(image: CalendarImage, years: readonly number[]): WorkCalendar | null {
  const blocks = weekendBlocks(image).slice(0, 12);
  if (blocks.length < 12) return null;
  // Semua bulan sama besar; median menutup selisih tepi akibat scan.
  const cellW = median(blocks.map((b) => b.x1 - b.x0)) / 2;
  const cellH = median(blocks.map((b) => b.y1 - b.y0)) / 7;
  // Kertas jarang masuk mesin scan lurus sempurna: kemiringan diukur dari bulan
  // paling kiri dan paling kanan di baris pertama.
  const first = blocks[0]!;
  const last = blocks.findLast((b) => Math.abs(b.y0 - first.y0) < cellH * 3)!;
  const tilt = last === first ? 0 : (last.y0 - first.y0) / (last.x0 - first.x0);
  const cellAt = (month: number, index: number): Rect => {
    const dx = ((index % 7) - 5.5) * cellW;
    const dy = (Math.floor(index / 7) - 2) * cellH;
    const x = (blocks[month]!.x0 + blocks[month]!.x1) / 2 + dx - tilt * dy;
    const y = blocks[month]!.y0 + 3.5 * cellH + dy + tilt * dx;
    return { x0: x - cellW / 2, y0: y - cellH / 2, x1: x + cellW / 2, y1: y + cellH / 2 };
  };
  const filled = blocks.map((_, month) =>
    Array.from({ length: 42 }, (_unused, index) => hasNumber(image, cellAt(month, index))));

  /** Kotak pertama yang berisi tanggal 1, dan jumlah harinya. */
  const layout = (year: number, month: number) => ({
    offset: (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7,
    days: new Date(Date.UTC(year, month + 1, 0)).getUTCDate(),
  });
  let year = 0;
  let fewest = Infinity;
  for (const candidate of years) {
    let wrong = 0;
    filled.forEach((cells, month) => {
      const { offset, days } = layout(candidate, month);
      cells.forEach((has, index) => { if (has !== (index >= offset && index < offset + days)) wrong++; });
    });
    if (wrong < fewest) { fewest = wrong; year = candidate; }
  }
  // Tahun yang salah meleset paling sedikit ±20 dari 504 kotak.
  if (fewest > 10) return null;

  const days: CalendarDay[] = [];
  for (let month = 0; month < 12; month++) {
    const { offset, days: count } = layout(year, month);
    for (let day = 0; day < count; day++) {
      const index = offset + day;
      const cell = cellAt(month, index);
      const mark = markOf(image, cell, index % 7 >= 5);
      if (!mark) continue;
      const date = new Date(Date.UTC(year, month, 1) + day * DAY).toISOString().slice(0, 10);
      days.push({
        date,
        mark,
        name: mark === 'NATIONAL' ? nationalHolidayName(date) : mark === 'JOINT' ? 'Cuti Bersama' : '',
        box: { x: cell.x0 / image.width, y: cell.y0 / image.height, width: cellW / image.width, height: cellH / image.height },
      });
    }
  }
  return { year, days };
}

function markOf(image: CalendarImage, cell: Rect, weekend: boolean): CalendarMark | null {
  if (share(image, cell, INSIDE, isRed) > 0.5) return 'NATIONAL';
  if (share(image, cell, INSIDE, isGreen) > 0.5) return 'JOINT';
  // Sabtu–Minggu memang bukan hari kerja; tanda lain di sana tidak menambah libur.
  if (weekend) return null;
  if (share(image, cell, INSIDE, isBlue) > 0.15) return 'SHIFT';
  // Bingkai (segi enam, palang) melewati tepi atas DAN bawah kotak. Satu tepi
  // saja bisa berarti garis tabel.
  const dark = (r: number, g: number, b: number) => Math.max(r, g, b) < 150;
  const edge = (y0: number) => share(image, cell, { x0: 0.3, x1: 0.7, y0, y1: y0 + 0.34 }, dark);
  return edge(-0.16) > 0.05 && edge(0.82) > 0.05 ? 'SYMBOL' : null;
}
