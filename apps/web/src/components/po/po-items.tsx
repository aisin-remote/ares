'use client';

import { useState } from 'react';
import { FileSpreadsheet, Search } from 'lucide-react';
import type { LivePoOverview } from '@ares/contracts';
import { Card, CardHeader } from '@/components/ui/card';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';

const number = (value: number) => value.toLocaleString('id-ID');

/** Satu baris per item PO, sengaja tidak dikelompokkan per nomor PO — keputusan pemilik proyek 2026-12-30. */
export function PoItems({ items, month }: { items: LivePoOverview['items']; month: string }) {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const visible = term ? items.filter(row =>
    [row.sapPoNo, row.partNo, row.partName].some(value => value?.toLowerCase().includes(term))
  ) : items;

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <CardHeader
          icon={FileSpreadsheet}
          title="Item PO"
          subtitle={<span aria-live="polite">{term ? `${visible.length} dari ` : ''}{items.length} item</span>}
        />
        {items.length > 1 && (
          <label className="mx-6 mb-4 flex h-10 w-full items-center gap-2 rounded-full border border-line bg-field px-4 focus-within:border-line-strong sm:mb-0 sm:w-72">
            <Search className="size-4 shrink-0 text-ink-muted" aria-hidden />
            <input
              type="search"
              aria-label="Cari nomor PO atau part"
              placeholder="Cari nomor PO atau part"
              className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-ink-muted"
              value={query}
              onChange={event => setQuery(event.target.value)}
            />
          </label>
        )}
      </div>
      <Table scroll>
        <thead><tr>
          <Th sticky="left">PO / item</Th><Th>Part</Th><Th align="right">Qty PO</Th>
          <Th align="right">Sudah dipesan</Th><Th align="right">Sisa</Th><Th>Keterangan</Th>
        </tr></thead>
        <tbody>
          {visible.length ? visible.map(row => (
            <Tr key={`${row.sapPoNo}-${row.item}`}>
              <Td sticky="left" strong className="whitespace-nowrap font-mono text-[13px]">{row.sapPoNo} / {row.item}</Td>
              <Td><span className="block font-semibold">{row.partNo}</span><span className="text-xs text-ink-muted">{row.partName}</span></Td>
              <Td align="right" className="whitespace-nowrap tabular-nums">{number(row.openQty)} {row.uom}</Td>
              <Td align="right" className="tabular-nums">{number(row.orderedPcs)}</Td>
              <Td align="right" className={`tabular-nums font-semibold ${row.remainingPcs === 0 ? 'text-ng' : ''}`}>{number(row.remainingPcs)}</Td>
              <Td className="whitespace-nowrap text-xs text-ink-muted">
                {!row.isActive ? 'PO/item ditutup di SAP' : row.remainingPcs === 0 ? 'Habis' : row.source === 'SAP' ? 'Dari SAP' : 'Input lokal'}
              </Td>
            </Tr>
          )) : <EmptyState colSpan={6}>{term ? 'Nomor PO atau part tidak ditemukan.' : 'Belum ada PO untuk ' + month + '.'}</EmptyState>}
        </tbody>
      </Table>
    </Card>
  );
}
