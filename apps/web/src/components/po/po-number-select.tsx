'use client';

import { useState, useTransition } from 'react';
import { SelectSearch } from '@/components/ui/select-search';
import { selectPoAction } from '@/app/(app)/po/actions';

export function PoNumberSelect({ month, supplier, name, poNos, activePoNos, selectedPoNo, editable }: {
  month: string; supplier: string; name: string; poNos: string[]; activePoNos: string[];
  selectedPoNo: string | null; editable: boolean;
}) {
  const [error, setError] = useState('');
  const [pending, startTransition] = useTransition();
  return <div className="min-w-44 max-w-64" onKeyDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
    <SelectSearch value={selectedPoNo ?? ''} ariaLabel={`Nomor PO ${name}`} placeholder="Pilih nomor PO"
      disabled={!editable || pending || !activePoNos.length} required
      options={poNos.map(no => ({ value: no, label: activePoNos.includes(no) ? no : `${no} (ditutup)`, disabled: !activePoNos.includes(no) }))}
      onValueChange={poNo => {
        if (!poNo || poNo === selectedPoNo || pending) return;
        setError('');
        startTransition(async () => {
          const result = await selectPoAction(month, supplier, poNo);
          if ('error' in result) setError(result.error);
        });
      }} />
    {pending && <p role="status" className="mt-1 text-xs text-ink-muted">Menyimpan pilihan…</p>}
    {error && <p role="alert" className="mt-1 text-xs text-ng">{error}</p>}
    {!pending && !error && !selectedPoNo && activePoNos.length > 0 && <p className="mt-1 text-xs text-warn">Pilih PO untuk order bulan ini.</p>}
  </div>;
}
