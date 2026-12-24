'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { apiFetch, ApiRequestError } from '@/lib/api';
import { requirePermission } from '@/lib/session';

export async function savePrintTiming(early: boolean) {
  await requirePermission('setting.write');
  try {
    await apiFetch('/picklists/settings/kanban-print', {
      method: 'PUT',
      body: JSON.stringify({ value: early ? 'ON_ISSUE' : 'AFTER_CONFIRMATION' }),
    });
    revalidatePath('/settings/policy');
    return null;
  } catch (error) {
    unstable_rethrow(error);
    return error instanceof ApiRequestError ? error.message : 'Pengaturan gagal disimpan. Coba lagi.';
  }
}
