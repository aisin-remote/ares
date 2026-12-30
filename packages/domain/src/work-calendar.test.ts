import { describe, expect, it } from 'vitest';
import { nationalHolidayName, pdfJpegs, readWorkCalendar, type CalendarImage } from './work-calendar';

type Color = [number, number, number];
const WHITE: Color = [255, 255, 255];
const BLUE: Color = [177, 205, 228];
const RED: Color = [211, 161, 161];
const GREEN: Color = [115, 168, 92];
const DARK: Color = [70, 80, 80];
const YEARS = [2025, 2026, 2027, 2028, 2029, 2030];
const CW = 24;
const CH = 16;

/** Gambar kalender tiruan dengan warna dan susunan yang sama seperti hasil scan. */
function paint(year: number, marks: Record<string, 'red' | 'green' | 'shift' | 'frame'>, options: { months?: number; tilt?: number } = {}): CalendarImage {
  const width = 1000;
  const height = 700;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const tilt = options.tilt ?? 0;
  const rect = (x0: number, y0: number, w: number, h: number, color: Color, inside = (_x: number, _y: number) => true) => {
    for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) {
      if (!inside((x - x0) / w, (y - y0) / h)) continue;
      const i = (Math.round(y + tilt * x) * width + Math.round(x - tilt * y)) * 4;
      data.set(color, i);
    }
  };
  for (let month = 0; month < (options.months ?? 12); month++) {
    const left = 60 + (month % 4) * 220;
    const top = 40 + Math.floor(month / 4) * 200;
    rect(left + 5 * CW, top, 2 * CW, 7 * CH, BLUE);
    const offset = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7;
    const days = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    for (let day = 1; day <= days; day++) {
      const at = offset + day - 1;
      const x = left + (at % 7) * CW;
      const y = top + (Math.floor(at / 7) + 1) * CH;
      const mark = marks[`${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`];
      if (mark === 'red') rect(x, y, CW, CH, RED);
      if (mark === 'green') rect(x, y, CW, CH, GREEN);
      // Sabtu–Minggu yang masuk kerja separuh putih; hari kerja yang ganti shift separuh biru.
      if (mark === 'shift') rect(x, y, CW, CH, at % 7 >= 5 ? WHITE : BLUE, (fx, fy) => fx > fy);
      if (mark === 'frame') rect(x, y, CW, CH, DARK, (_fx, fy) => fy < 0.1 || fy > 0.9);
      rect(x + 8, y + 5, 8, 6, DARK);
    }
  }
  return { data, width, height };
}

const MARKS = {
  '01-01': 'red', '01-04': 'green', '02-28': 'shift', '03-05': 'shift', '03-08': 'red', '03-15': 'frame', '05-01': 'red',
  '12-24': 'shift', '12-25': 'red', '12-26': 'red', '12-31': 'green',
} as const;

const read = (image: CalendarImage, years: readonly number[] = YEARS) => {
  const result = readWorkCalendar(image, years);
  return result && { year: result.year, days: result.days.map(({ date, mark }) => `${date} ${mark}`) };
};

const EXPECTED = {
  year: 2027,
  days: [
    '2027-01-01 NATIONAL', '2027-01-04 JOINT', '2027-03-05 SHIFT', '2027-03-08 NATIONAL', '2027-03-15 SYMBOL', '2027-05-01 NATIONAL',
    '2027-12-24 SHIFT', '2027-12-25 NATIONAL', '2027-12-26 NATIONAL', '2027-12-31 JOINT',
  ],
};

describe('readWorkCalendar', () => {
  it('membaca tahun dan tanggal dari letak kotak berwarna', () => {
    expect(read(paint(2027, MARKS))).toEqual(EXPECTED);
  });

  it('tetap benar bila kertas miring', () => {
    expect(read(paint(2027, MARKS, { tilt: 0.03 }))).toEqual(EXPECTED);
  });

  it('membedakan tahun kabisat dan memberi letak kotak untuk pratinjau', () => {
    const result = readWorkCalendar(paint(2028, { '02-29': 'red' }), YEARS)!;
    expect(result.year).toBe(2028);
    expect(result.days).toMatchObject([{ date: '2028-02-29', name: 'Libur Nasional' }]);
    // Februari 2028: tanggal 29 di Selasa, baris minggu ke-5.
    expect(result.days[0]!.box.x * 1000).toBeCloseTo(60 + 220 + CW, 0);
    expect(result.days[0]!.box.y * 700).toBeCloseTo(40 + 5 * CH, 0);
  });

  it('menolak gambar yang tidak lengkap, kosong, atau tahunnya di luar pilihan', () => {
    expect(read(paint(2027, MARKS, { months: 11 }))).toBeNull();
    expect(read({ data: new Uint8ClampedArray(400).fill(255), width: 10, height: 10 })).toBeNull();
    expect(read(paint(2027, MARKS), [2025, 2026])).toBeNull();
  });
});

describe('pdfJpegs', () => {
  it('mengambil gambar JPEG dari PDF, yang terbesar lebih dulu', () => {
    const bytes = Uint8Array.from([
      ...Buffer.from('%PDF-1.3 stream\nteks biasa\nendstream stream\r\n'), 0xff, 0xd8, 0xff, 1,
      ...Buffer.from('endstream stream\n'), 0xff, 0xd8, 0xff, 1, 2, 3, ...Buffer.from('endstream'),
    ]);
    expect(pdfJpegs(bytes).map((jpeg) => [...jpeg])).toEqual([[0xff, 0xd8, 0xff, 1, 2, 3], [0xff, 0xd8, 0xff, 1]]);
    expect(pdfJpegs(Uint8Array.from(Buffer.from('%PDF-1.7')))).toEqual([]);
  });
});

describe('nationalHolidayName', () => {
  it.each([
    ['2024-02-08', 'Isra Mikraj Nabi Muhammad SAW'], ['2024-02-10', 'Tahun Baru Imlek'], ['2024-03-11', 'Hari Suci Nyepi'],
    ['2024-03-29', 'Wafat Yesus Kristus'], ['2024-05-23', 'Hari Raya Waisak'], ['2025-03-29', 'Hari Suci Nyepi'],
    ['2025-03-31', 'Idul Fitri'], ['2025-05-29', 'Kenaikan Yesus Kristus'], ['2025-09-05', 'Maulid Nabi Muhammad SAW'],
    ['2026-03-19', 'Hari Suci Nyepi'], ['2026-03-22', 'Idul Fitri'], ['2026-05-31', 'Hari Raya Waisak'],
    // Seluruh libur nasional pada kalender kerja 2027.
    ['2027-01-01', 'Tahun Baru Masehi'], ['2027-01-05', 'Isra Mikraj Nabi Muhammad SAW'], ['2027-02-06', 'Tahun Baru Imlek'],
    ['2027-03-08', 'Hari Suci Nyepi'], ['2027-03-10', 'Idul Fitri'], ['2027-03-11', 'Idul Fitri'], ['2027-03-26', 'Wafat Yesus Kristus'],
    ['2027-03-28', 'Kebangkitan Yesus Kristus (Paskah)'], ['2027-05-01', 'Hari Buruh Internasional'], ['2027-05-06', 'Kenaikan Yesus Kristus'],
    ['2027-05-17', 'Idul Adha'], ['2027-05-20', 'Hari Raya Waisak'], ['2027-06-01', 'Hari Lahir Pancasila'], ['2027-06-06', 'Tahun Baru Islam'],
    ['2027-08-15', 'Maulid Nabi Muhammad SAW'], ['2027-08-17', 'Proklamasi Kemerdekaan'], ['2027-12-25', 'Kelahiran Yesus Kristus'],
    ['2027-12-26', 'Isra Mikraj Nabi Muhammad SAW'], ['2027-11-10', 'Libur Nasional'],
  ])('%s → %s', (date, name) => expect(nationalHolidayName(date)).toBe(name));
});
