'use server';

import { revalidatePath } from 'next/cache';
import { notFound, redirect, unstable_rethrow } from 'next/navigation';
import { getEntityDef, isMasterEntity, isStagingMasterEntity, stagingMasterDef, type HolidaysBulkInput, type HolidaysBulkResult, type SupplierReference } from '@ares/contracts';
import { apiFetch, apiUpload, ApiRequestError } from '@/lib/api';
import { getSessionUser } from '@/lib/session';
import { getMasterOptions } from '@/lib/queries';
import type { RefOptions } from '@/components/master/master-form';

export async function loadMasterFormOptionsAction(rawEntity: string): Promise<
  { options: RefOptions } | { error: string }
> {
  if (!isMasterEntity(rawEntity) || rawEntity === 'bom') return { error: 'Entitas master tidak dikenal.' };
  const user = await getSessionUser();
  if (!user) redirect('/login');
  const allowed = user.permissions.includes(rawEntity === 'users' ? 'user.write' : 'master.read')
    || ((rawEntity === 'vendorCutoffs' || rawEntity === 'holidays') && user.permissions.includes('setting.write'));
  if (!allowed || (user.role !== 'admin' && user.role !== 'ppic')) notFound();
  const def = isStagingMasterEntity(rawEntity) ? stagingMasterDef(rawEntity) : getEntityDef(rawEntity);
  const refs = [...new Set(def.fields
    .filter((field) => field.kind === 'reference' && !field.readOnly && field.refEntity)
    .map((field) => field.refEntity!))];
  try {
    const lists = await Promise.all(refs.map((ref) => ref === 'vendors' && rawEntity === 'vendorCutoffs'
      ? apiFetch<SupplierReference[]>('/sap/master/suppliers') : getMasterOptions(ref)));
    return { options: Object.fromEntries(refs.map((ref, index) => [ref, lists[index]!])) };
  } catch (error) {
    unstable_rethrow(error);
    return { error: 'Pilihan formulir belum dapat dimuat. Coba kembali.' };
  }
}

export type FormState = { ok?: boolean; error?: string; fieldErrors?: Record<string, string> };

function errorState(error: unknown): FormState {
  if (error instanceof ApiRequestError) {
    const details = (error.body as { details?: Array<{ field: string; message: string }> } | null)
      ?.details;
    if (details?.length)
      return {
        error: error.message,
        fieldErrors: Object.fromEntries(details.map((d) => [d.field, d.message])),
      };
    return { error: error.message };
  }
  return { error: 'Sistem tidak bisa dihubungi. Periksa jaringan.' };
}

function refreshMaster(entity: string) {
  revalidatePath(`/master/${entity}`);
  revalidatePath('/settings/cutoff');
  revalidatePath('/settings/policy');
  revalidatePath('/settings/holiday');
  revalidatePath('/picklist/baru');
}

export async function saveMasterAction(_state: FormState, formData: FormData): Promise<FormState> {
  const rawEntity = String(formData.get('__entity') ?? '');
  if (!isMasterEntity(rawEntity)) return { error: 'Entitas master tidak dikenal.' };
  const rawId = String(formData.get('__id') ?? '');
  const live = isStagingMasterEntity(rawEntity);
  const id = rawId && !live ? Number(rawId) : null;
  if (rawId && !live && (!Number.isSafeInteger(id) || !id || id < 1))
    return { error: 'ID data tidak valid.' };

  const body: Record<string, unknown> = {};
  const def = live ? stagingMasterDef(rawEntity) : getEntityDef(rawEntity);
  const user = rawEntity === 'users' ? await getSessionUser() : null;
  let included: string[] | null = null;
  try {
    const value = formData.get('__fields');
    if (value) { const parsed = JSON.parse(String(value)); if (!Array.isArray(parsed) || parsed.some(x => typeof x !== 'string')) return { error: 'Formulir tidak valid.' }; included = parsed; }
  } catch { return { error: 'Formulir tidak valid.' }; }
  for (const field of def.fields) {
    if (field.name === 'otpEnabled' && user?.role !== 'admin') continue;
    if (field.readOnly || (included && !included.includes(field.name))) continue;
    if (field.kind === 'boolean') body[field.name] = formData.has(field.name);
    else {
      const value = String(formData.get(field.name) ?? '');
      // Kolom password kosong pada edit berarti tetap memakai password lama.
      if (field.kind !== 'password' || value) body[field.name] = value;
    }
  }

  try {
    if (live && !rawId) return { error: 'Pilih data yang tersedia di staging SAP.' };
    const path = rawEntity === 'vendorCutoffs' ? `/sap/master/cutoffs${id ? `/${id}` : ''}`
      : live ? `/sap/master/live/${rawEntity}/${encodeURIComponent(rawId)}` : `/master/${rawEntity}${id ? `/${id}` : ''}`;
    await apiFetch(path, {
      method: live || id ? 'PATCH' : 'POST',
      body: JSON.stringify(body),
    });
    refreshMaster(rawEntity);
    return { ok: true };
  } catch (error) {
    unstable_rethrow(error);
    return errorState(error);
  }
}

export async function setMasterActiveAction(
  entity: string,
  id: number | string,
  isActive: boolean,
): Promise<FormState> {
  if (!isMasterEntity(entity) || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1)
    return { error: 'Data tidak valid.' };
  try {
    await apiFetch(entity === 'vendorCutoffs' ? `/sap/master/cutoffs/${id}` : `/master/${entity}/${id}/active`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive }),
    });
    refreshMaster(entity);
    return { ok: true };
  } catch (error) {
    unstable_rethrow(error);
    return errorState(error);
  }
}

export interface SaveOrderStandardsResult {
  saved: number;
  inactive: number;
  unchanged: number;
}

export async function saveOrderStandardsAction(input: {
  vendorId: string;
  lines: Array<{ vendorPartId: string; standardKanban: number | null }>;
}): Promise<SaveOrderStandardsResult | { error: string }> {
  try {
    const result = await apiFetch<SaveOrderStandardsResult>('/sap/master/standards', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
    refreshMaster('orderStandards');
    revalidatePath('/queue');
    return result;
  } catch (error) {
    unstable_rethrow(error);
    const state = errorState(error);
    return { error: state.error ?? 'Standar order gagal disimpan.' };
  }
}

/** F-05: simpan tanggal libur yang sudah diperiksa di pratinjau PDF. */
export async function saveHolidaysAction(items: HolidaysBulkInput['items']): Promise<HolidaysBulkResult | { error: string }> {
  try {
    const result = await apiFetch<HolidaysBulkResult>('/master/holidays/bulk', { method: 'PUT', body: JSON.stringify({ items }) });
    refreshMaster('holidays');
    return result;
  } catch (error) {
    unstable_rethrow(error);
    const state = errorState(error);
    return { error: Object.values(state.fieldErrors ?? {})[0] ?? state.error ?? 'Kalender libur gagal disimpan.' };
  }
}

// ─── BOM (F-03): upload Excel & penguraian ───────────────────────────────────

export interface BomImportResult {
  inserted: number;
  updated: number;
  skipped: number;
  errors: Array<{ row: number; message: string }>;
}

export async function importBomAction(
  _state: BomImportResult | { error: string } | null,
  formData: FormData,
): Promise<BomImportResult | { error: string }> {
  const file = formData.get('file');
  if (!(file instanceof File) || file.size === 0)
    return { error: 'Pilih berkas Excel (.xlsx) dulu.' };
  const upload = new FormData();
  upload.set('file', file, file.name);
  try {
    const res = await apiUpload<BomImportResult>('/master/bom/import', upload);
    refreshMaster('bom');
    return res;
  } catch (error) {
    unstable_rethrow(error);
    const state = errorState(error);
    return { error: state.error ?? 'Unggahan gagal.' };
  }
}

export interface BomExplodeResult {
  root: { id: number; partNo: string; name: string; qty: number };
  onDate: string;
  lines: Array<{
    partId: number;
    partNo: string;
    name: string;
    uom: string;
    level: number;
    qty: number;
  }>;
  leaves: Array<{ partId: number; partNo: string; name: string; uom: string; qty: number }>;
}

export async function explodeBomAction(input: {
  partId: number;
  qty: number;
  onDate?: string;
}): Promise<BomExplodeResult | { error: string }> {
  const query = new URLSearchParams({ partId: String(input.partId), qty: String(input.qty) });
  if (input.onDate) query.set('onDate', input.onDate);
  try {
    return await apiFetch<BomExplodeResult>(`/master/bom/explode?${query.toString()}`);
  } catch (error) {
    unstable_rethrow(error);
    const state = errorState(error);
    return { error: state.error ?? 'Gagal mengurai BOM.' };
  }
}
