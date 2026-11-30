import type { MasterEntity } from '@ares/contracts';
import { bomLines, holidays, orderStandards, parts, users, vendorCutoffs, vendorParts, vendors } from './schema/index';
import { eq, inArray, sql } from 'drizzle-orm';

/** Satu pemetaan registry ke tabel untuk API dan pembacaan Server Component. */
export const MASTER_TABLES = {
  vendors,
  parts,
  vendorParts,
  orderStandards,
  vendorCutoffs,
  holidays,
  users,
  bom: bomLines,
} satisfies Record<MasterEntity, unknown>;

export function getMasterTable(entity: MasterEntity) {
  return MASTER_TABLES[entity];
}

/** Histori tetap memakai ID lama; daftar master hanya memuat sumber staging terverifikasi. */
export function masterSourceFilter(entity: string) {
  if (entity === 'vendors') return eq(vendors.source, 'SAP');
  if (entity === 'parts') return eq(parts.source, 'SAP');
  if (entity === 'vendorParts') return eq(vendorParts.source, 'SAP');
  if (entity === 'vendorCutoffs') return inArray(vendorCutoffs.vendorId,
    sql`(select ${vendors.id} from ${vendors} where ${vendors.source} = 'SAP')`);
  if (entity === 'orderStandards') return inArray(orderStandards.vendorPartId,
    sql`(select ${vendorParts.id} from ${vendorParts} where ${vendorParts.source} = 'SAP')`);
  return undefined;
}
