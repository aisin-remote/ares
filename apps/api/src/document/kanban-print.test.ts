import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '@ares/db';
import type { QueueService } from '../queue/queue.service';
import { DocumentService } from './document.service';

// Vitest memuat modul ESM langsung tanpa jembatan CommonJS milik Nest.
vi.mock('./pdf-runtime', () => ({
  reactPdf: () => import('@react-pdf/renderer'),
  qrPng: async (text: string) => (await import('bwip-js')).toBuffer({ bcid: 'qrcode', text, scale: 5, padding: 20 }),
}));

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ares-print-'));
  vi.stubEnv('STORAGE_DIR', dir);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function fixture() {
  const header = { picklistNo: '727010400100', revision: 0, status: 'DOWNLOADED', shippedAt: null as Date | null };
  const policy: {value: string}[] = [];
  const cards = Array.from({ length: 30 }, (_, i) => ({
    id: '01MAGT964W5R7D4WKJB4SYKP' + String(i).padStart(2, '0'),
    serial: i + 1, picklistLineId: i < 20 ? 1 : 2, boxShipped: i < 20 ? 15 : 8,
  }));
  const db = { select: (fields: Record<string, unknown>) => {
    const query = {
      from: () => query, innerJoin: () => query, where: () => query,
      limit: async () => 'value' in fields ? policy : [header],
      orderBy: async () => cards,
    };
    return query;
  }};
  const queue = { add: vi.fn() };
  const service = new DocumentService(db as unknown as Database, queue as unknown as QueueService);
  const print = async () => {
    const rows = await service['cardsFor'](1, !!header.shippedAt);
    await service['saveCards']({
      picklistNo: header.picklistNo, revision: header.revision, cycle: 1, cutoffAt: new Date(),
      deliveryDate: '2027-01-04', arrivalTime: '09:00', vendorName: 'TEST', sapVendorNo: 'TEST',
      plantCode: 'BODY', plantName: 'BODY', truckStation: null,
      cards: rows.map(c => ({ kanbanId: c.id, serial: c.serial, partNo: 'TEST', partName: 'TEST',
        supplierPartNo: 'TEST', uom: 'PC', backNo: 'TEST', rack: null, boxType: null, qtyPerBox: 20 })),
    });
    const result = await service.fileFor(1, 'kanban', 3);
    const pdf = await readFile(result.path);
    expect(pdf.toString('ascii', 0, 4)).toBe('%PDF');
    return { ids: rows.map(c => c.id), path: result.path };
  };
  return { service, header, policy, cards, print, queue };
}

it('menahan PDF dan CSV lama sampai dokumen koreksi siap', async () => {
  const { service, header } = fixture();
  Object.assign(header, { status: 'ISSUED', pdfReadyAt: null });
  await expect(service.fileFor(1, 'picklist', 3)).rejects.toThrow('dibuat ulang');
  await expect(service.fileFor(1, 'csv', 3)).rejects.toThrow('dibuat ulang');
});

it('mengantrekan render ulang dokumen tanpa menerbitkan order lagi', async () => {
  const queue = { add: vi.fn() };
  const db = { select: () => ({ from: () => ({ where: async () => [{ picklistId: 12 }] }) }) };
  const service = new DocumentService(db as unknown as Database, queue as unknown as QueueService);
  await service.enqueueMissingDocuments();
  expect(queue.add).toHaveBeenCalledTimes(1);
  expect(queue.add).toHaveBeenCalledWith(expect.any(String), 'render-pdf', { picklistId: 12 });
});

it.each([0, 1])('mengunci PDF dan ZIP sebelum konfirmasi revisi %i', async revision => {
  const { service, header, queue } = fixture();
  header.revision = revision;
  const base = join(dir, 'picklist', header.picklistNo + '-r' + revision);
  await mkdir(join(dir, 'picklist'));
  await writeFile(base + '-picklist.pdf', 'sheet');
  await writeFile(base + '-kanban.pdf', 'old');
  await expect(service.fileFor(1, 'kanban', 3)).rejects.toThrow('setelah konfirmasi');
  for (const kind of ['picklist', 'csv', 'delivery'] as const) {
    await expect(service.fileFor(1, kind, 3)).rejects.toThrow('setelah konfirmasi');
  }
  await expect(service.bundle(1, 3)).rejects.toThrow('setelah konfirmasi');
  header.shippedAt = new Date();
  header.status = 'SHIPPED';
  expect((await service.fileFor(1, 'picklist', 3)).path).toBe(base + '-picklist.pdf');
  const { data } = await service.bundle(1, 3);
  expect(data.includes('order-sheet.pdf')).toBe(true);
  expect(data.includes('kanban.pdf')).toBe(false);
  expect(queue.add).toHaveBeenCalledTimes(1);
});

it('mode awal 30, kirim 15+8, recovery 7, cetak ulang memakai file yang sama', async () => {
  const { service, header, policy, cards, print } = fixture();
  policy.push({ value: 'ON_ISSUE' });
  const initial = await print();
  expect(initial.ids).toHaveLength(30);
  header.shippedAt = new Date();
  header.status = 'SHIPPED';
  await expect(service.fileFor(1, 'kanban', 3)).rejects.toThrow('belum selesai');
  const shipped = await print();
  expect(shipped.ids).toHaveLength(23);
  expect(shipped.path).not.toBe(initial.path);
  expect((await service.fileFor(1, 'kanban', 3)).path).toBe(shipped.path);
  policy[0]!.value = 'AFTER_CONFIRMATION';
  header.revision = 1;
  header.shippedAt = null;
  await expect(service.fileFor(2, 'kanban', 3)).rejects.toThrow('setelah konfirmasi');
  const remaining = cards.filter(c => !shipped.ids.includes(c.id));
  cards.splice(0, cards.length, ...remaining.map(c => ({ ...c, boxShipped: c.picklistLineId === 1 ? 5 : 2 })));
  header.shippedAt = new Date();
  const recovery = await print();
  expect(recovery.ids).toHaveLength(7);
  expect(new Set([...shipped.ids, ...recovery.ids])).toEqual(new Set(initial.ids));
});
