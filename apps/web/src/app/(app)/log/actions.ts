'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { apiFetch, ApiRequestError } from '@/lib/api';
import { requirePermission } from '@/lib/session';

export async function resolveErrorsAction(ids: number[]): Promise<{ resolved: number } | { error: string }> {
  await requirePermission('log.resolve');
  try {
    const result = await apiFetch<{ resolved: number }>('/system-logs/resolve', { method: 'POST', body: JSON.stringify({ ids }) });
    revalidatePath('/log');
    return result;
  } catch (err) {
    unstable_rethrow(err);
    return { error: err instanceof ApiRequestError ? err.message : 'Sistem tidak bisa dihubungi. Periksa jaringan.' };
  }
}
