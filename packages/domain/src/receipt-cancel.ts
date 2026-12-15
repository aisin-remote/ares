/**
 * F-40: boleh tidaknya receipt dibatalkan, dilihat dari status GR-nya di outbox
 * (`null` = belum dikumpulkan).
 *
 * LOCKED: GR sedang/sudah di staging, tetapi SAP belum memberi nomor dokumennya.
 * Tanpa nomor itu pembalik tidak bisa dibuat, dan barang yang diterima ulang
 * akan menjadi GR kedua di SAP. REVERSAL baru berlaku setelah GR POSTED.
 */
export function receiptCancelMode(grStatus: string | null | undefined): 'FREE' | 'REVERSAL' | 'LOCKED' {
  if (grStatus === 'PROCESSING' || grStatus === 'STAGED') return 'LOCKED';
  return grStatus === 'POSTED' ? 'REVERSAL' : 'FREE';
}

/** F-40: kembali ke keadaan sebelum sesi penerimaan; scan lama tetap tercatat. */
export function picklistStatusAfterReceiptCancel(input: {
  shippedAt: Date | null;
  downloadedAt: Date | null;
}): 'SHIPPED' | 'DOWNLOADED' | 'ISSUED' {
  if (input.shippedAt) return 'SHIPPED';
  if (input.downloadedAt) return 'DOWNLOADED';
  return 'ISSUED';
}

/** Kanban yang diterima tanpa konfirmasi supplier kembali menjadi PRINTED. */
export function kanbanStatusAfterReceiptCancel(autoShipped: boolean): 'PRINTED' | 'SHIPPED' {
  return autoShipped ? 'PRINTED' : 'SHIPPED';
}
