'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import type { PoSyncJob } from '@ares/contracts';
import { apiFetch, ApiRequestError } from '@/lib/api';
import { requirePermission } from '@/lib/session';

export async function syncPoAction(month: string, preview: boolean): Promise<{ queued: true; jobId?: string } | { error: string }> {
  await requirePermission('sap.po.sync');
  try {
    return await apiFetch('/sap/po/sync', { method: 'POST', body: JSON.stringify({ month, preview }) });
  } catch (err) {
    unstable_rethrow(err);
    return { error: toMessage(err) };
  }
}

export async function selectPoAction(month: string, supplier: string, poNo: string): Promise<{ selectedPoNo: string } | { error: string }> {
  await requirePermission('picklist.issue');
  try {
    const result = await apiFetch<{ selectedPoNo: string }>('/sap/po/selection', {
      method: 'PUT', body: JSON.stringify({ month, supplier, poNo }),
    });
    revalidatePath('/po');
    revalidatePath('/po/[vendorId]', 'page');
    return result;
  } catch (error) {
    unstable_rethrow(error);
    return { error: toMessage(error) };
  }
}

export async function setPoPullDayAction(day: number): Promise<{ pullDay: number } | { error: string }> {
  await requirePermission('setting.write');
  try {
    const result = await apiFetch<{ pullDay: number }>('/sap/po/schedule', { method: 'PUT', body: JSON.stringify({ day }) });
    revalidatePath('/po');
    return result;
  } catch (err) {
    unstable_rethrow(err);
    return { error: toMessage(err) };
  }
}

export async function poJobAction(jobId: string): Promise<PoSyncJob | { error: string }> {
  await requirePermission('outbox.read');
  try {
    const result = await apiFetch<PoSyncJob>(`/sap/po/jobs/${encodeURIComponent(jobId)}`);
    if (result.state === 'completed') {
      revalidatePath('/po');
      revalidatePath('/po/[vendorId]', 'page');
    }
    return result;
  } catch (err) {
    unstable_rethrow(err);
    return { error: toMessage(err) };
  }
}

function toMessage(err: unknown): string {
  return err instanceof ApiRequestError ? err.message : 'Sistem tidak bisa dihubungi. Periksa jaringan.';
}
