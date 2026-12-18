/**
 * F-40: boleh tidaknya receipt dibatalkan, dilihat dari status GR-nya di outbox
 * (`null` = belum dikumpulkan).
 *
 * LOCKED: GR sedang/sudah di staging, tetapi SAP belum memberi nomor dokumennya.
 * Tanpa nomor itu pembalik tidak bisa dibuat, dan barang yang diterima ulang
 * akan menjadi GR kedua di SAP. REVERSAL baru berlaku setelah GR POSTED dan
 * gateway sanggup mengirim pembaliknya.
 *
 * ponytail: gateway staging belum menulis GR_REVERSAL (VB_RDS_CANCEL memakai
 * CHR_FLG_DEL='1' + nomor dokumen); sampai itu GR terposting tetap terkunci.
 */
export function receiptCancelMode(
  grStatus: string | null | undefined,
  reversalSupported = true,
): 'FREE' | 'REVERSAL' | 'LOCKED' {
  if (grStatus === 'PROCESSING' || grStatus === 'STAGED') return 'LOCKED';
  if (grStatus === 'POSTED') return reversalSupported ? 'REVERSAL' : 'LOCKED';
  return 'FREE';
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
