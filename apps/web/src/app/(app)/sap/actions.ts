'use server';

import { revalidatePath } from 'next/cache';
import { notFound, unstable_rethrow } from 'next/navigation';
import { apiFetch, ApiRequestError } from '@/lib/api';
import type { MasterSyncJob, SapVbDoc, SapVbJob } from '@ares/contracts';
import { requirePermission } from '@/lib/session';

/** F-01/F-02: tarik master dari staging SAP lewat worker. */
export async function syncMasterAction(preview: boolean): Promise<{ queued: true; jobId?: string } | { error: string }> {
  await requirePermission('sap.master.sync');
  try {
    return await apiFetch('/sap/master/sync', { method: 'POST', body: JSON.stringify({ preview }) });
  } catch (err) {
    unstable_rethrow(err);
    return { error: toMessage(err) };
  }
}

export async function masterJobAction(jobId: string): Promise<MasterSyncJob | { error: string }> {
  await requirePermission('outbox.read');
  try {
    const result = await apiFetch<MasterSyncJob>(`/sap/master/jobs/${encodeURIComponent(jobId)}`);
    if (result.state === 'completed') revalidatePath('/sap');
    return result;
  } catch (err) {
    unstable_rethrow(err);
    return { error: toMessage(err) };
  }
}

function toMessage(err: unknown): string {
  if (err instanceof ApiRequestError) return err.message;
  return 'Sistem tidak bisa dihubungi. Periksa jaringan.';
}

async function requireSapAdmin(permission: string) {
  const user = await requirePermission(permission);
  if (user.role !== 'admin') notFound();
}

/** Mengumpulkan sekarang juga, tanpa menunggu putaran berikutnya. */
export async function collectNowAction(): Promise<
  { dikumpulkan: number; ditahan: number; dilewati: number; dilepas: number } | { error: string }
> {
  await requireSapAdmin('outbox.collect');
  try {
    const res = await apiFetch<{
      dikumpulkan: number;
      ditahan: number;
      dilewati: number;
      dilepas: number;
    }>('/sap/collect', { method: 'POST' });
    revalidatePath('/sap');
    return res;
  } catch (err) {
    unstable_rethrow(err);
    return { error: toMessage(err) };
  }
}

/** Sementara: jalankan program VB untuk penerimaan yang tampil di layar. */
export async function runVbAction(docs: SapVbDoc[]): Promise<{ jobId?: string } | { error: string }> {
  await requireSapAdmin('outbox.retry');
  try {
    return await apiFetch<{ jobId?: string }>('/sap/vb', { method: 'POST', body: JSON.stringify({ docs }) });
  } catch (err) {
    unstable_rethrow(err);
    return { error: toMessage(err) };
  }
}

export async function vbJobAction(jobId: string): Promise<SapVbJob | { error: string }> {
  await requireSapAdmin('outbox.read');
  try {
    return await apiFetch<SapVbJob>(`/sap/vb/jobs/${encodeURIComponent(jobId)}`);
  } catch (err) {
    unstable_rethrow(err);
    return { error: toMessage(err) };
  }
}

export async function retryAction(ids: number[]): Promise<
  { diulang: number; tetapDitahan: number; dijadwalkan: boolean } | { error: string }
> {
  await requireSapAdmin('outbox.retry');
  try {
    const res = await apiFetch<{ diulang: number; tetapDitahan: number; dijadwalkan: boolean }>('/sap/retry', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
    revalidatePath('/sap');
    return res;
  } catch (err) {
    unstable_rethrow(err);
    return { error: toMessage(err) };
  }
}

export async function holdAction(ids: number[]): Promise<{ ditahan: number } | { error: string }> {
  await requireSapAdmin('outbox.hold');
  try {
    const res = await apiFetch<{ ditahan: number }>('/sap/hold', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    });
    revalidatePath('/sap');
    return res;
  } catch (err) {
    unstable_rethrow(err);
    return { error: toMessage(err) };
  }
}
