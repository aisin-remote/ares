import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { ManualOrderImportError, parseManualOrderWorkbook } from './manual-order-import';

async function workbook(lines: Array<[string, number]>): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('ORDER_MANUAL');
  sheet.getCell('B3').value = '00001234';
  sheet.getCell('B4').value = new Date('2026-09-25T00:00:00Z');
  sheet.getCell('B5').value = '09:30';
  sheet.getCell('B6').value = 'Order tambahan';
  sheet.getRow(8).values = ['NOMOR_MATERIAL_SAP', 'JUMLAH_KANBAN'];
  lines.forEach((line, index) => { sheet.getRow(9 + index).values = line; });
  return Buffer.from(await book.xlsx.writeBuffer());
}

describe('parseManualOrderWorkbook', () => {
  it('membaca template portal dengan jumlah kanban dan tetap menerima header lama', async () => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.readFile('../web/public/templates/template-order-manual.xlsx');
    const sheet = book.getWorksheet('ORDER_MANUAL')!;
    expect(sheet.getCell('B8').value).toBe('JUMLAH_KANBAN');
    sheet.getCell('B3').value = 'A10002';
    sheet.getCell('B4').value = '2026-12-28';
    sheet.getRow(9).values = ['32159430500', 10];
    for (const header of ['JUMLAH_KANBAN', 'JUMLAH_BOX']) {
      sheet.getCell('B8').value = header;
      const parsed = await parseManualOrderWorkbook(Buffer.from(await book.xlsx.writeBuffer()));
      expect(parsed.lines[0]).toMatchObject({ sapMaterialNo: '32159430500', boxes: 10 });
    }
  });

  it('membaca satu order dan menolak material ganda', async () => {
    await expect(parseManualOrderWorkbook(await workbook([['MAT-01', 2], ['MAT-02', 3]])))
      .resolves.toEqual({
        sapVendorNo: '00001234',
        deliveryDate: '2026-09-25',
        note: 'Order tambahan',
        lines: [
          { row: 9, sapMaterialNo: 'MAT-01', boxes: 2 },
          { row: 10, sapMaterialNo: 'MAT-02', boxes: 3 },
        ],
      });

    await expect(parseManualOrderWorkbook(await workbook([['MAT-01', 2], ['MAT-01', 1]])))
      .rejects.toBeInstanceOf(ManualOrderImportError);
  });
});
