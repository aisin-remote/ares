import { vendorParts, type Transaction } from '@ares/db';
import type { StagingMasterService } from './staging-master.service';

// Integration fixtures use synthetic vendor parts that do not exist in SAP.
export const packagingFixture = {
  async orderPackaging(tx: Transaction) {
    const rows = await tx.select({ id: vendorParts.id, qtyPerBox: vendorParts.qtyPerBox, backNo: vendorParts.backNo }).from(vendorParts);
    return Object.fromEntries(rows.map(row => [row.id, row]));
  },
} as unknown as StagingMasterService;
