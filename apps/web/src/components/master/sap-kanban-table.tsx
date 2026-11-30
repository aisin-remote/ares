import Link from 'next/link';
import { Pencil } from 'lucide-react';
import type { SapKanbanMasterRow } from '@ares/contracts';
import { Table, Th, Td, Tr, EmptyState } from '@/components/ui/table';

export function SapKanbanTable({ rows, query, page }: { rows: SapKanbanMasterRow[]; query: string; page: number }) {
  return <Table scroll>
    <thead><tr>
      <Th>Supplier</Th><Th>Part</Th><Th>Back no</Th><Th>Plant / lokasi</Th>
      <Th>Kemasan / rak</Th><Th align="right">Qty per kanban</Th><Th sticky="right">Aksi</Th>
    </tr></thead>
    <tbody>
      {rows.length === 0 ? <EmptyState colSpan={7}>Data supplier–part tidak ditemukan di staging SAP.</EmptyState> : rows.map((row) => {
        const params = new URLSearchParams({ supplierId: row.supplierId, material: row.material, q: query, page: String(page) });
        if (row.kanbanId !== null) params.set('kanbanId', String(row.kanbanId));
        const actionClass = 'inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-full border border-line px-4 text-sm font-semibold transition-colors hover:bg-surface focus-visible:outline-2 focus-visible:outline-accent';
        return <Tr key={`${row.supplierId}/${row.material}/${row.kanbanId ?? 'new'}`}>
          <Td><div className="font-semibold">{row.supplierName ?? row.supplierId}</div><div className="mt-1 text-xs text-ink-muted">{row.supplierId}</div></Td>
          <Td><div className="font-semibold">{row.partNo}</div><div className="mt-1 text-xs text-ink-muted">{row.partName ?? 'Part belum tersedia'}</div>
            <div className="mt-1 text-xs text-ink-muted">{row.kanbanId === null ? 'Master kanban belum dibuat' : `Kanban #${row.kanbanId}`}</div>
            {row.blockedReason && <p className="mt-2 max-w-72 text-xs text-warn">{row.blockedReason}</p>}
          </Td>
          <Td>{row.backNo ?? '—'}</Td>
          <Td><div>{row.plant ?? '—'}</div><div className="mt-1 text-xs text-ink-muted">{row.slocTo ?? row.locations ?? '—'}</div></Td>
          <Td><div>{row.boxType ?? '—'}</div><div className="mt-1 text-xs text-ink-muted">{row.rack ?? '—'}</div></Td>
          <Td align="right"><span className="font-semibold tabular-nums">{row.qty?.toLocaleString('id-ID') ?? '—'}</span><p className="mt-1 text-xs text-ink-muted">{row.uom ?? '—'}</p></Td>
          <Td sticky="right">{row.blockedReason
            ? <button type="button" disabled title={row.blockedReason} className={`${actionClass} opacity-50`}><Pencil aria-hidden className="size-4" />Ubah</button>
            : <Link href={`/master/kanban/ubah?${params}`} prefetch={false} aria-label={`Ubah kanban ${row.supplierId} ${row.partNo}`} className={actionClass}><Pencil aria-hidden className="size-4" />Ubah</Link>}
          </Td>
        </Tr>;
      })}
    </tbody>
  </Table>;
}
