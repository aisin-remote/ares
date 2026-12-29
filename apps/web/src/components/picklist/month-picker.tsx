'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';

export function PicklistMonthPicker({ month, status, claim }: {
  month: string;
  status?: string;
  claim: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  return (
    <label className="flex items-center gap-2 text-sm font-semibold">
      Bulan kirim
      <input
        type="month"
        key={month}
        defaultValue={month}
        required
        min="1000-01"
        max="9999-11"
        disabled={pending}
        className="h-11 rounded-input border border-line bg-field px-4 disabled:opacity-60"
        onChange={({ currentTarget: input }) => {
          if (!input.value || !input.validity.valid) {
            input.value = month;
            return;
          }
          const query = new URLSearchParams({ month: input.value });
          if (claim) query.set('type', 'CLAIM');
          else if (status) query.set('status', status);
          startTransition(() => router.push('/picklist?' + query, { scroll: false }));
        }}
      />
    </label>
  );
}
