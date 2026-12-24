'use client';

import { useState, useTransition } from 'react';
import { savePrintTiming } from './actions';

export function PrintPolicy({ early }: { early: boolean }) {
  const [choice, setChoice] = useState(early);
  const [pending, start] = useTransition();
  const [message, setMessage] = useState('');
  return (
    <section className="mb-7 rounded-card border border-line bg-card p-5">
      <h2 className="text-lg font-bold">Waktu cetak kanban</h2>
      <p className="mt-1 text-sm text-ink-muted">
        Berlaku untuk semua supplier, termasuk order aktif dan recovery. Setelah konfirmasi, jumlah kartu mengikuti jumlah box yang dikirim.
      </p>
      <fieldset disabled={pending} className="my-4 grid gap-3 md:grid-cols-2">
        <legend className="sr-only">Kanban dapat dicetak mulai</legend>
        {[false, true].map(option => (
          <label key={String(option)} className={'flex cursor-pointer items-start gap-3 rounded-2xl border p-4 ' + (choice === option ? 'border-ink' : 'border-line')}>
            <input type="radio" name="timing" className="mt-1 accent-ink" checked={choice === option}
              onChange={() => { setChoice(option); setMessage(''); }} />
            <span>
              <strong className="block text-sm">{option ? 'Saat Order Sheet terbit' : 'Setelah konfirmasi kirim'}</strong>
              <span className="text-sm text-ink-muted">{option ? 'Supplier bisa mencetak seluruh jumlah pesanan sebelum konfirmasi.' : 'Supplier hanya bisa mencetak kanban untuk box yang dikonfirmasi.'}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="flex flex-wrap items-center gap-4">
        <button type="button" disabled={pending || choice === early}
          className="h-10 rounded-full bg-accent px-5 text-sm font-semibold text-white disabled:opacity-40"
          onClick={() => start(async () => {
            const error = await savePrintTiming(choice);
            setMessage(error ?? 'Waktu cetak kanban tersimpan.');
          })}>{pending ? 'Menyimpan...' : 'Simpan waktu cetak'}</button>
        <span role="status" className="text-sm">{message}</span>
      </div>
    </section>
  );
}
