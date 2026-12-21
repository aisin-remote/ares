'use server';

import { revalidatePath } from 'next/cache';
import { unstable_rethrow } from 'next/navigation';
import { apiFetch, ApiRequestError } from '@/lib/api';

export interface MesActionState { ok?: string; error?: string }
const message = (error: unknown) => error instanceof ApiRequestError ? error.message : 'Sistem tidak bisa dihubungi. Periksa jaringan.';

export async function syncMesAction(): Promise<MesActionState> {
  try {
    await apiFetch('/mes/sync', { method: 'POST' });
    revalidatePath('/consumption');
    return { ok: 'Pengambilan data dimulai. Hasilnya muncul dalam beberapa detik.' };
  } catch (error) {
    unstable_rethrow(error);
    return { error: message(error) };
  }
}

export async function addFakeMesAction(_previous: MesActionState, form: FormData): Promise<MesActionState> {
  try {
    await apiFetch('/mes/fake', { method: 'POST', body: JSON.stringify({
      id: String(form.get('id') ?? ''),
      partNo: String(form.get('partNo') ?? ''),
      qty: Number(form.get('qty')),
      line: String(form.get('line') ?? ''),
      producedAt: new Date(String(form.get('producedAt') ?? '')).toISOString(),
    }) });
    revalidatePath('/consumption');
    return { ok: 'Record uji ditambahkan. Tekan Ambil data sekarang untuk memprosesnya.' };
  } catch (error) {
    unstable_rethrow(error);
    return { error: message(error) };
  }
}
