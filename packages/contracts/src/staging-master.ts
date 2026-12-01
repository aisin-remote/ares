import { getEntityDef, type MasterEntity } from './master/registry';
import { z } from 'zod';

export type StagingMasterEntity = 'vendors' | 'parts' | 'vendorParts';
export const isStagingMasterEntity = (entity: string): entity is StagingMasterEntity =>
  entity === 'vendors' || entity === 'parts' || entity === 'vendorParts';

export function stagingMasterDef(entity: StagingMasterEntity) {
  const def = getEntityDef(entity as MasterEntity);
  return { ...def, fields: def.fields.filter(field => entity !== 'vendorParts' || field.name !== 'poItemDefaultId')
    .map(field => entity === 'vendorParts' && field.name !== 'usesKanban' ? { ...field, readOnly: true } : field) };
}

export interface StagingMasterList {
  data: Array<Record<string, unknown> & { id: string }>;
  meta: { page: number; perPage: number; total: number; totalPages: number };
  options: Record<string, Array<{ value: string | number; label: string; short?: string }>>;
}

export interface SupplierReference { value: string; label: string; key?: string; code: string; name: string }
export interface SupplierOrderStandard {
  id: string; name: string; sapVendorNo: string;
  parts: Array<{ id: string; partNo: string; partName: string; backNo: string; qtyPerKanban: number;
    usesKanban: boolean; uom: string; standardKanban: number | null }>;
}
export const supplierStandardsSchema = z.object({
  vendorId: z.string().trim().min(1).max(16),
  lines: z.array(z.object({ vendorPartId: z.string().min(1).max(80), standardKanban: z.number().int().min(0).max(2_147_483_647).nullable() }).strict()).min(1).max(3000),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.lines.map(line => line.vendorPartId)).size !== value.lines.length) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lines'], message: 'Part duplikat.' });
});
