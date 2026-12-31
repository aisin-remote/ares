'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Plus, Pencil, Power, Check, X, AlertCircle, ClipboardCheck } from 'lucide-react';
import type { EntityDef, MasterEntity } from '@ares/contracts';
import { MasterForm, type RefOptions } from './master-form';
import { loadMasterFormOptionsAction, setMasterActiveAction } from '@/app/(app)/master/actions';
import { cn } from '../ui/cn';
import { useFeedback } from '../ui/feedback-provider';

type Row = Record<string, unknown> & { id: number | string };

/**
 * Tabel data master beserta aksinya.
 *
 * Komponen klien karena harus mengelola keadaan panel formulir dan konfirmasi
 * nonaktif. Definisi entitas dioper dari server — isinya hanya string, angka, dan
 * array, jadi aman melewati batas RSC (berbeda dengan komponen ikon).
 */
export function MasterTable({
  def,
  entity,
  rows,
  options,
  refLabels,
  listFieldNames,
  toolbar,
  toolbarHeading,
  footer,
  embedded = false,
  canViewReadiness = false,
}: {
  def: EntityDef;
  entity: MasterEntity;
  rows: Row[];
  options: RefOptions;
  /** Peta id -> label untuk kolom referensi, disiapkan di server. */
  refLabels: Record<string, Record<string, string>>;
  listFieldNames?: string[];
  toolbar?: React.ReactNode;
  toolbarHeading?: React.ReactNode;
  /** Paging; di luar area gulir supaya tidak ikut bergeser ke samping. */
  footer?: React.ReactNode;
  /** Dipasang di dalam kartu halaman, jadi tanpa bingkai dan baris tombol sendiri. */
  embedded?: boolean;
  canViewReadiness?: boolean;
}) {
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [formOptions, setFormOptions] = useState<RefOptions>(options);
  const [loadingForm, setLoadingForm] = useState(false);
  /**
   * Dinaikkan setiap kali panel dibuka, dipakai sebagai `key` MasterForm.
   *
   * useActionState menyimpan hasil terakhir. Tanpa remount, `state.ok` dari
   * penyimpanan sebelumnya masih bernilai true saat panel dibuka lagi, dan
   * efek penutup langsung menutupnya kembali — panel seolah tidak mau terbuka.
   */
  const [formKey, setFormKey] = useState(0);
  const [confirmId, setConfirmId] = useState<number | string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const feedback = useFeedback();

  const listFields = def.fields.filter((f) =>
    listFieldNames ? listFieldNames.includes(f.name) : f.inList,
  );
  const canToggleActive = def.fields.some((f) => f.name === 'isActive' && !f.readOnly);
  const canEdit = def.fields.some((f) => !f.readOnly);
  const showReadiness = entity === 'vendors' && canViewReadiness;
  const showActions = canEdit || canToggleActive || showReadiness;

  function openCreate() {
    if (def.allowCreate === false) return;
    if (entity === 'orderStandards') {
      router.push('/master/orderStandards/baru');
      return;
    }
    void openForm(null);
  }

  function openEdit(row: Row) {
    void openForm(row);
  }

  async function openForm(row: Row | null) {
    if (loadingForm || pending) return;
    setError(null);
    setLoadingForm(true);
    try {
      let nextOptions = options;
      if (def.fields.some((field) => field.kind === 'reference' && !field.readOnly)) {
        const result = await loadMasterFormOptionsAction(entity);
        if ('error' in result) { setError(result.error); return; }
        nextOptions = { ...options, ...result.options };
      }
      setFormOptions(nextOptions);
      const editingRow = row ? { ...row } : null;
      if (editingRow && entity === 'vendorCutoffs') {
        const supplier = nextOptions.vendors?.find(option => option.key === String(row?.vendorId));
        if (supplier) editingRow.vendorId = supplier.value;
      }
      setEditing(editingRow);
      setFormKey((k) => k + 1);
      setFormOpen(true);
    } catch {
      setError('Pilihan formulir belum dapat dimuat. Coba kembali.');
    } finally {
      setLoadingForm(false);
    }
  }

  function doToggleActive(id: number | string, isActive: boolean) {
    setError(null);
    startTransition(async () => {
      const res = await setMasterActiveAction(entity, Number(id), !isActive);
      if (res.error) setError(res.error);
      else {
        setConfirmId(null);
        feedback.success(
          isActive
            ? `${def.singular} berhasil dinonaktifkan`
            : `${def.singular} berhasil diaktifkan`,
        );
        router.refresh();
      }
    });
  }

  return (
    <>
      {embedded ? null : <div className={cn('mb-4 flex gap-4', toolbarHeading ? 'flex-col xl:flex-row xl:items-center xl:justify-between' : 'justify-end')}>
        {toolbarHeading ? <div className="min-w-0 flex-1">{toolbarHeading}</div> : null}
        <div className={cn('flex gap-3', toolbar ? 'w-full flex-col items-stretch sm:w-auto sm:flex-row sm:items-center sm:justify-end' : 'items-center justify-end')}>
          {toolbar}
          {def.allowCreate !== false && <button
          type="button"
          onClick={openCreate}
          disabled={loadingForm || pending}
          className="inline-flex h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-accent px-5 text-[14px] font-semibold text-white transition-colors hover:bg-accent-soft"
        >
          <Plus className="size-[18px]" strokeWidth={2.4} aria-hidden />
          Tambah {def.singular}
          </button>}
        </div>
      </div>}

      {loadingForm && <p role="status" className="mb-4 text-sm text-ink-muted">Memuat formulir…</p>}

      {error ? (
        <div
          role="alert"
          className={cn('mb-4 flex items-start gap-2 rounded-2xl border border-ng/25 bg-ng/8 px-4 py-3 text-[14px] text-ng', embedded && 'mx-6 mt-4')}
        >
          <AlertCircle className="mt-0.5 size-4 shrink-0" strokeWidth={2} aria-hidden />
          <span className="flex-1">{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Tutup pesan">
            <X className="size-4" strokeWidth={2} aria-hidden />
          </button>
        </div>
      ) : null}

      <div className={embedded ? undefined : 'overflow-hidden rounded-card border border-line bg-card'}>
      <div className="scroll-slim relative overflow-x-auto">
        <table className="w-full border-collapse text-[14px]">
          <thead>
            <tr>
              {listFields.map((f) => (
                <th
                  key={f.name}
                  scope="col"
                  className={cn(
                    'whitespace-nowrap border-b border-line px-5 py-3 text-[12px] font-semibold uppercase tracking-wide text-ink-muted',
                    f.numeric ? 'text-right' : 'text-left',
                  )}
                >
                  {f.label}
                </th>
              ))}
              {showActions && <th scope="col" className={cn('w-px border-b border-line px-5 py-3', entity === 'vendorCutoffs' && 'sticky right-0 z-10 border-l bg-card text-xs font-semibold uppercase tracking-wide text-ink-muted')}>
                <span className={entity === 'vendorCutoffs' ? '' : 'sr-only'}>Aksi</span>
              </th>}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={listFields.length + Number(showActions)}
                  className="px-5 py-14 text-center text-[14px] text-ink-muted"
                >
                  {entity === 'vendorCutoffs' ? 'Belum ada jadwal yang sesuai. Tambahkan jadwal pada menu Cutoff Supplier.' : def.allowCreate === false ? 'Tidak ada data yang sesuai di staging SAP.' : <>
                    Belum ada data {def.label.toLowerCase()}. Tekan
                    <span className="font-semibold text-ink"> Tambah {def.singular} </span>
                    untuk membuat yang pertama.
                  </>}
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr
                  key={row.id}
                  className="group transition-colors duration-150 last:[&>td]:border-b-0 hover:bg-surface"
                >
                  {listFields.map((f) => (
                    <td
                      key={f.name}
                      className={cn(
                        'border-b border-line px-5 py-3.5 text-ink-soft',
                        f.numeric && 'tabular text-right',
                      )}
                    >
                      {f.name === 'otpEnabled' && !options.roles?.some(role => role.key === 'supplier' && String(role.value) === String(row.roleId))
                        ? <span className="text-ink-muted">Tidak diperlukan</span>
                        : renderCell(f.name, row[f.name], f.kind, refLabels[f.name])}
                    </td>
                  ))}
                  {showActions && <td className={cn('border-b border-line px-5 py-3.5', entity === 'vendorCutoffs' && 'sticky right-0 z-10 border-l bg-card group-hover:bg-surface')}>
                    <div className="flex items-center justify-end gap-1.5">
                      {confirmId === row.id ? (
                        <>
                          <span className="mr-1 whitespace-nowrap text-[13px] text-ink-muted">
                            {row.isActive === false ? 'Aktifkan?' : 'Nonaktifkan?'}
                          </span>
                          <button
                            type="button"
                            onClick={() => doToggleActive(row.id, row.isActive !== false)}
                            disabled={pending}
                            aria-label={row.isActive === false ? 'Ya, aktifkan' : 'Ya, nonaktifkan'}
                            className="grid size-9 place-items-center rounded-full bg-ng text-white transition-colors hover:opacity-90 disabled:opacity-50"
                          >
                            <Check className="size-4" strokeWidth={2.4} aria-hidden />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmId(null)}
                            aria-label="Batal"
                            className="grid size-9 place-items-center rounded-full border border-line transition-colors hover:bg-card"
                          >
                            <X className="size-4" strokeWidth={2.2} aria-hidden />
                          </button>
                        </>
                      ) : (
                        // Tombol aksi selalu terlihat, tidak disembunyikan
                        // sampai disapu kursor. Layar di lantai produksi banyak
                        // yang berupa layar sentuh, dan di sana hover tidak ada
                        // sama sekali — aksi yang hanya muncul saat hover
                        // menjadi mustahil ditemukan.
                        <>
                          {showReadiness && <Link href={`/suppliers/readiness/${encodeURIComponent(String(row.sapVendorNo ?? row.id))}`}
                            aria-label={`Cek kesiapan supplier ${String(row.sapVendorNo ?? row.id)}`}
                            className="inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-line bg-card px-3 text-ink-soft transition-colors hover:border-line-strong hover:text-ink"><ClipboardCheck className="size-4" strokeWidth={1.8} aria-hidden />Cek kesiapan</Link>}
                          {canEdit && <button
                            type="button"
                            onClick={() => openEdit(row)}
                            disabled={loadingForm || pending}
                            aria-label={`Ubah ${entity === 'vendorCutoffs' ? `cutoff ${refLabels.vendorId?.[String(row.vendorId)] ?? row.vendorId}` : String(row.sapVendorNo ?? row.partNo ?? row.npk ?? row.id)}`}
                            className={cn('inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-line bg-card text-ink-muted transition-colors hover:border-line-strong hover:text-ink', entity === 'vendorCutoffs' ? 'px-3' : 'w-9')}
                          >
                            <Pencil className="size-4" strokeWidth={1.8} aria-hidden />
                            {entity === 'vendorCutoffs' ? 'Ubah' : null}
                          </button>}
                          {canToggleActive ? (
                            <button
                              type="button"
                              onClick={() => {
                                setError(null);
                                setConfirmId(row.id);
                              }}
                              aria-label={`${row.isActive === false ? 'Aktifkan' : 'Nonaktifkan'} ${String(row.sapVendorNo ?? row.partNo ?? row.npk ?? row.id)}`}
                              className="grid size-9 place-items-center rounded-full border border-line bg-card text-ink-muted transition-colors hover:border-ng/40 hover:text-ng"
                            >
                              <Power className="size-4" strokeWidth={1.8} aria-hidden />
                            </button>
                          ) : null}
                        </>
                      )}
                    </div>
                  </td>}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {footer}
      </div>

      <MasterForm
        key={formKey}
        def={def}
        entity={entity}
        row={editing}
        options={formOptions}
        open={formOpen}
        onClose={() => setFormOpen(false)}
      />
    </>
  );
}

function renderCell(name: string, value: unknown, kind: string, labels?: Record<string, string>) {
  if (kind === 'boolean') {
    const on = Boolean(value);
    return (
      <span
        className={cn(
          'inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-[12px] font-semibold',
          on ? 'bg-ok/10 text-ok' : 'bg-line text-ink-muted',
        )}
      >
        <span className={cn('size-1.5 rounded-full', on ? 'bg-ok' : 'bg-ink-muted')} />
        {on ? 'Aktif' : 'Nonaktif'}
      </span>
    );
  }

  if (kind === 'reference') {
    if (value === null || value === undefined) return <span className="text-ink-muted">—</span>;
    return labels?.[String(value)] ?? String(value);
  }

  if (value === null || value === undefined || value === '') {
    return <span className="text-ink-muted">—</span>;
  }

  if (kind === 'select') {
    return (
      <span className="inline-flex items-center rounded-full border border-line px-3 py-1.5 text-[12px]">
        {String(value)}
      </span>
    );
  }

  if (name === 'workdays' || name === 'deliveryDays') {
    const dayNames = ['Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu', 'Minggu'];
    const days = String(value)
      .split(',')
      .map((day) => dayNames[Number(day.trim()) - 1])
      .filter(Boolean);
    return days.length === 5 && days.join(',') === dayNames.slice(0, 5).join(',')
      ? 'Setiap hari'
      : days.join(', ');
  }

  return String(value);
}
