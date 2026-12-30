'use client';

import { useState } from 'react';
import { ChevronDown, FileSpreadsheet, Search } from 'lucide-react';
import type { LivePoOverview } from '@ares/contracts';
import { Card, CardHeader } from '@/components/ui/card';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';

const number = (value: number) => value.toLocaleString('id-ID');
type Items = LivePoOverview['items'];

function PoGroup({ po, rows, initiallyOpen }: { po: string; rows: Items; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const totals = new Map<string, { openQty: number; orderedPcs: number; remainingPcs: number }>();
  for (const row of rows) {
    const sum = totals.get(row.uom) ?? { openQty: 0, orderedPcs: 0, remainingPcs: 0 };
    sum.openQty += row.openQty;
    sum.orderedPcs += row.orderedPcs;
    sum.remainingPcs += row.remainingPcs;
    totals.set(row.uom, sum);
  }

  return (
    <tbody>
      <tr className="border-b border-line bg-surface text-sm font-semibold">
        <th scope="rowgroup" colSpan={2} className="text-left">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="flex w-full items-center gap-3 whitespace-nowrap px-6 py-4 text-ink hover:underline"
          >
            <ChevronDown aria-hidden className={`size-4 transition-transform ${open ? '' : '-rotate-90'}`} />
            <span className="text-left">
              <span className="tabular-nums">PO {po}</span>
              <span className="ml-3 rounded-full border border-line bg-card px-2 py-0.5 text-xs text-ink-soft">
                {rows.length} item
              </span>
              {/* Isi PO terbaca tanpa harus dibuka satu per satu. */}
              {!open && <span className="mt-1 block max-w-64 truncate text-xs font-normal text-ink-muted">
                {[...new Set(rows.map(row => row.partNo))].join(', ')}
              </span>}
            </span>
          </button>
        </th>
        {(['openQty', 'orderedPcs', 'remainingPcs'] as const).map(field => (
          <td key={field} className="whitespace-nowrap px-6 py-3 text-right tabular-nums">
            {Array.from(totals, ([uom, sum]) => (
              <div key={uom}>{number(sum[field])} <span className="text-xs font-normal text-ink-muted">{uom}</span></div>
            ))}
          </td>
        ))}
        <td />
      </tr>
      {open && rows.map(row => (
        <Tr key={row.item}>
          <Td sticky="left" className="whitespace-nowrap pl-12 font-mono text-[13px]">{row.item}</Td>
          <Td><span className="block whitespace-nowrap font-semibold">{row.partNo}</span><span className="text-xs text-ink-muted">{row.partName}</span></Td>
          <Td align="right" className="whitespace-nowrap tabular-nums">{number(row.openQty)} {row.uom}</Td>
          <Td align="right" className="tabular-nums">{number(row.orderedPcs)}</Td>
          <Td align="right" className={`tabular-nums font-semibold ${row.remainingPcs === 0 ? 'text-ng' : ''}`}>{number(row.remainingPcs)}</Td>
          <Td className="whitespace-nowrap text-xs text-ink-muted">
            {!row.isActive ? 'PO/item ditutup di SAP' : row.remainingPcs === 0 ? 'Habis' : row.source === 'SAP' ? 'Dari SAP' : 'Input lokal'}
          </Td>
        </Tr>
      ))}
    </tbody>
  );
}

export function PoItems({ items, month }: { items: LivePoOverview['items']; month: string }) {
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const visible = term ? items.filter(row =>
    [row.sapPoNo, row.partNo, row.partName].some(value => value?.toLowerCase().includes(term))
  ) : items;
  const groups = new Map<string, Items>();
  for (const row of visible) {
    const group = groups.get(row.sapPoNo);
    if (group) group.push(row);
    else groups.set(row.sapPoNo, [row]);
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <CardHeader
          icon={FileSpreadsheet}
          title="Item PO"
          subtitle={<span aria-live="polite">{groups.size} PO · {visible.length} item{term && ' · Subtotal sesuai hasil pencarian'}</span>}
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
        {groups.size ? Array.from(groups, ([po, rows]) => (
          <PoGroup key={term + ':' + po} po={po} rows={rows} initiallyOpen={!!term || groups.size === 1} />
        )) : (
          <tbody><EmptyState colSpan={6}>{term ? 'Nomor PO atau part tidak ditemukan.' : 'Belum ada PO untuk ' + month + '.'}</EmptyState></tbody>
        )}
      </Table>
    </Card>
  );
}
