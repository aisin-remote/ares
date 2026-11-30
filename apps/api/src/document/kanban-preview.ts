import type { SapKanbanMasterRow } from '@ares/contracts';
import { kanbanDocument } from './kanban-doc';
import { qrPng, reactPdf } from './pdf-runtime';
import type { KanbanDocData } from './document.types';

export async function renderKanbanPreview(row: SapKanbanMasterRow, qty: number, backNo: string, truckStation: string | null): Promise<Buffer> {
  const data: KanbanDocData = {
    preview: true, picklistNo: '', revision: 0, cycle: 0,
    cutoffAt: new Date(0), deliveryDate: '', arrivalTime: '',
    vendorName: row.supplierName!, sapVendorNo: row.supplierId,
    plantCode: row.plant ?? '', plantName: '', truckStation,
    cards: [{ kanbanId: 'PREVIEW', serial: 0, partNo: row.partNo, partName: row.partName!,
      supplierPartNo: row.partNo, uom: row.uom!, backNo, rack: row.rack, boxType: row.boxType, qtyPerBox: qty }],
  };
  // Prefix ini tidak diterima scanner receiving sebagai kanban transaksi.
  const qr = new Map([['PREVIEW', await qrPng(`PREVIEW|${row.material}|${qty}`)]]);
  const pdf = await reactPdf();
  return pdf.renderToBuffer(kanbanDocument(pdf, data, qr));
}
