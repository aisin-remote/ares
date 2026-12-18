import { describe, expect, it } from 'vitest';
import { kanbanStatusAfterReceiptCancel, picklistStatusAfterReceiptCancel, receiptCancelMode } from './receipt-cancel';

describe('pembatalan receipt (F-40)', () => {
  it('bebas selama GR belum keluar, terkunci di staging, dan reversal setelah SAP memberi nomor', () => {
    for (const status of [null, undefined, 'PENDING', 'HELD', 'FAILED', 'SKIPPED']) expect(receiptCancelMode(status)).toBe('FREE');
    for (const status of ['PROCESSING', 'STAGED']) expect(receiptCancelMode(status)).toBe('LOCKED');
    expect(receiptCancelMode('POSTED')).toBe('REVERSAL');
    // Gateway staging belum bisa mengirim pembalik: GR terposting tetap terkunci.
    expect(receiptCancelMode('POSTED', false)).toBe('LOCKED');
    expect(receiptCancelMode('FAILED', false)).toBe('FREE');
  });

  it('mengembalikan picklist ke status sebelum penerimaan', () => {
    expect(picklistStatusAfterReceiptCancel({ shippedAt: null, downloadedAt: null })).toBe('ISSUED');
    expect(picklistStatusAfterReceiptCancel({ shippedAt: null, downloadedAt: new Date() })).toBe('DOWNLOADED');
    expect(picklistStatusAfterReceiptCancel({ shippedAt: new Date(), downloadedAt: new Date() })).toBe('SHIPPED');
  });

  it('mengembalikan kanban sesuai asal konfirmasi kirim', () => {
    expect(kanbanStatusAfterReceiptCancel(true)).toBe('PRINTED');
    expect(kanbanStatusAfterReceiptCancel(false)).toBe('SHIPPED');
  });
});
