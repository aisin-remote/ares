'use client';

import { useState, useTransition } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { ChevronDown, FileSpreadsheet } from 'lucide-react';
import type { LivePoOverview } from '@ares/contracts';
import { Card, CardHeader } from '@/components/ui/card';
import { LiveSearch } from '@/components/ui/live-search';
import { Pagination, type PageMeta } from '@/components/ui/pagination';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';

const number = (value: number) => value.toLocaleString('id-ID');

type Items = LivePoOverview['items'];

function ItemRows({ rows, grouped = false }: { rows: Items; grouped?: boolean }) {
  return rows.map(row => (
      <Tr key={`${row.sapPoNo}-${row.item}`}>
        <Td sticky="left" strong className="whitespace-nowrap font-mono text-[13px]">{grouped ? row.item : row.sapPoNo + ' / ' + row.item}</Td>
        <Td><span className="block font-semibold">{row.partNo}</span><span className="text-xs text-ink-muted">{row.partName}</span></Td>
        <Td align="right" className="whitespace-nowrap tabular-nums">{number(row.openQty)} {row.uom}</Td>
        <Td align="right" className="tabular-nums">{number(row.orderedPcs)}</Td>
        <Td align="right" className={`tabular-nums font-semibold ${row.remainingPcs === 0 ? 'text-ng' : ''}`}>{number(row.remainingPcs)}</Td>
        <Td className="whitespace-nowrap text-xs text-ink-muted">
          {!row.isActive ? 'PO/item ditutup di SAP' : row.remainingPcs === 0 ? 'Habis' : row.source === 'SAP' ? 'Dari SAP' : 'Input lokal'}
        </Td>
      </Tr>
  ));
}

function PoGroup({ po, rows, searching }: { po: string; rows: Items; searching: boolean }) {
  const [open, setOpen] = useState(searching);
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
      <tr className="border-b border-line bg-surface font-semibold">
        <th scope="rowgroup" colSpan={2} className="text-left">
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
            className="flex w-full items-center gap-3 whitespace-nowrap px-6 py-4 hover:underline">
            <ChevronDown aria-hidden className={open ? 'size-4' : 'size-4 -rotate-90'} />
            PO {po}
            <span className="rounded-full border border-line bg-card px-2 py-0.5 text-xs text-ink-soft">{rows.length} item</span>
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
      {open && <ItemRows rows={rows} grouped />}
    </tbody>
  );
}

/** Tampilan awal tetap satu baris per item. Pencarian dan halaman dikerjakan server. */
export function PoItems({ rows, meta, total, found, q, grouped, month }: {
  rows: Items; meta: PageMeta; total: number; found: number; q: string; grouped: boolean; month: string;
}) {
  const router = useRouter();
  const path = usePathname();
  const [pending, startTransition] = useTransition();
  const groups = new Map<string, Items>();
  if (grouped) {
    for (const row of rows) {
      const group = groups.get(row.sapPoNo);
      if (group) group.push(row);
      else groups.set(row.sapPoNo, [row]);
    }
  }

  function toggleGroup(on: boolean) {
    const params = new URLSearchParams(window.location.search);
    params.delete('page');
    if (on) params.set('group', '1');
    else params.delete('group');
    startTransition(() => router.replace(`${path}?${params}`, { scroll: false }));
  }

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <CardHeader
          icon={FileSpreadsheet}
          title="Item PO"
          subtitle={<span aria-live="polite">{q ? `${found} dari ` : ''}{total} item{grouped && ` · ${meta.total} PO`}{grouped && q && ' · Subtotal hasil pencarian'}</span>}
        />
        {total > 1 && (
          <div className="mx-6 my-3 flex flex-wrap items-center gap-3">
            <label className="flex cursor-pointer items-center gap-2 text-sm font-medium">
              <input type="checkbox" className="size-4 accent-accent" checked={grouped} disabled={pending}
                onChange={event => toggleGroup(event.target.checked)} />
              Kelompokkan per PO
            </label>
            <LiveSearch placeholder="Cari nomor PO atau part" />
          </div>
        )}
      </div>
      <Table scroll>
        <thead><tr>
          <Th sticky="left">PO / item</Th><Th>Part</Th><Th align="right">Qty PO</Th>
          <Th align="right">Sudah dipesan</Th><Th align="right">Sisa</Th><Th>Keterangan</Th>
        </tr></thead>
        {!rows.length ? (
          <tbody><EmptyState colSpan={6}>{q ? 'Nomor PO atau part tidak ditemukan.' : 'Belum ada PO untuk ' + month + '.'}</EmptyState></tbody>
        ) : grouped ? Array.from(groups, ([po, rows]) => (
          <PoGroup key={q + ':' + po} po={po} rows={rows} searching={!!q} />
        )) : (
          <tbody><ItemRows rows={rows} /></tbody>
        )}
      </Table>
      <Pagination meta={meta} />
    </Card>
  );
}
