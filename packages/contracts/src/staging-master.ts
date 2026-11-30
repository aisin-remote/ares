import { getEntityDef, type MasterEntity } from './master/registry';

export type StagingMasterEntity = 'vendors' | 'parts' | 'vendorParts';
export const isStagingMasterEntity = (entity: string): entity is StagingMasterEntity =>
  entity === 'vendors' || entity === 'parts' || entity === 'vendorParts';

export function stagingMasterDef(entity: StagingMasterEntity) {
  const def = getEntityDef(entity as MasterEntity);
  return { ...def, fields: def.fields.map(field => entity === 'vendorParts'
    && !['usesKanban', 'poItemDefaultId'].includes(field.name) ? { ...field, readOnly: true } : field) };
}

export interface StagingMasterList {
  data: Array<Record<string, unknown> & { id: string }>;
  meta: { page: number; perPage: number; total: number; totalPages: number };
  options: Record<string, Array<{ value: string | number; label: string; short?: string }>>;
}
