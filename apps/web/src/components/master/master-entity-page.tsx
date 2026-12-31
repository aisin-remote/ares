import Link from 'next/link';
import { notFound, unstable_rethrow } from 'next/navigation';
import { ClipboardCheck, Search } from 'lucide-react';
import { pageNumber, searchText } from '@ares/domain';
import { getEntityDef, isMasterEntity, isStagingMasterEntity, stagingMasterDef, type StagingMasterList, type MasterEntity } from '@ares/contracts';
import { getMasterOptions, listMaster } from '@/lib/queries';
import { PageHeader } from '@/components/ui/page-header';
import { Reveal } from '@/components/motion/reveal';
import { getSessionUser } from '@/lib/session';
import { MasterTable } from './master-table';
import { LiveSearch } from '@/components/ui/live-search';
import { Pagination } from '@/components/ui/pagination';
import { apiFetch, ApiRequestError } from '@/lib/api';
import { Card } from '@/components/ui/card';
import type { RefOptions } from './master-form';

type View = { section?: string; title?: string; description?: string; listFields?: string[]; formFields?: string[]; allowCreate?: boolean; intro?: React.ReactNode;
  /** Halaman menyusun sendiri kartu untuk tabel dan pencariannya. */
  layout?: (table: React.ReactNode, search: React.ReactNode) => React.ReactNode };

/** Pola master generik Avicenna, dipakai juga oleh tiga menu setting. */
export async function MasterEntityPage({ rawEntity, searchParams, view = {} }: {
  rawEntity: string;
  searchParams: Promise<{ page?: string; q?: string }>;
  view?: View;
}) {
  const user = await getSessionUser();
  if (user?.role !== 'ppic' && user?.role !== 'admin') notFound();
  if (!isMasterEntity(rawEntity)) notFound();
  const entity: MasterEntity = rawEntity;
  const live = isStagingMasterEntity(entity);
  const baseDef = live ? stagingMasterDef(entity) : getEntityDef(entity);
  const def = { ...baseDef, allowCreate: view.allowCreate ?? baseDef.allowCreate,
    fields: view.formFields ? baseDef.fields.filter(f => view.formFields!.includes(f.name)).map(f => f.name === 'vendorId' ? { ...f, readOnly: true } : f)
      : entity === 'orderStandards' ? baseDef.fields.map(f => f.name === 'vendorPartId' ? { ...f, readOnly: true } : f) : baseDef.fields };
  if (entity === 'users' && user.role !== 'admin')
    def.fields = def.fields.filter(field => field.name !== 'otpEnabled');
  const sp = await searchParams;
  const page = pageNumber(sp.page);
  const search = searchText(sp.q) || undefined;
  let result: StagingMasterList | Awaited<ReturnType<typeof listMaster>>;
  try {
    result = entity === 'vendorCutoffs' ? await apiFetch<StagingMasterList>(`/sap/master/cutoffs?${new URLSearchParams({ page: String(page), q: search ?? '' })}`)
      : entity === 'orderStandards' ? await apiFetch<StagingMasterList>(`/sap/master/standards/rows?${new URLSearchParams({ page: String(page), q: search ?? '' })}`)
      : live ? await apiFetch<StagingMasterList>(`/sap/master/live/${entity}?${new URLSearchParams({ page: String(page), perPage: '25', q: search ?? '' })}`)
      : await listMaster(entity, { page, perPage: 25, q: search });
  } catch (error) {
    unstable_rethrow(error);
    if (!live && entity !== 'vendorCutoffs' && entity !== 'orderStandards') throw error;
    return <><PageHeader crumbs={[{ label: 'Master Data' }, { label: def.label }]} title={def.label} />
      <Card className="p-6"><p role="alert" className="text-sm text-ng">{error instanceof ApiRequestError ? error.message : 'Master staging SAP belum dapat dibaca. Periksa koneksi API.'}</p></Card></>;
  }
  const { data, meta } = result;
  const refEntities = [...new Set(def.fields.filter((field) => field.kind === 'reference' && field.refEntity).map((field) => field.refEntity!))];
  const labelLists = await Promise.all(refEntities.map((ref) => {
    const fields = def.fields.filter((field) => field.kind === 'reference' && field.refEntity === ref);
    const ids = [...new Set(data.flatMap((row) => fields.map((field) => row[field.name])))]
      .filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id));
    return getMasterOptions(ref, true, ids);
  }));
  const options: RefOptions = 'options' in result ? { ...result.options } : {};
  refEntities.forEach((ref, index) => {
    options[ref] ??= labelLists[index] ?? [];
  });
  const refLabels: Record<string, Record<string, string>> = {};
  for (const field of def.fields) {
    if (field.kind !== 'reference' || !field.refEntity) continue;
    refLabels[field.name] = Object.fromEntries((options[field.refEntity] ?? []).map((option) => [String(option.value),
      entity === 'vendorCutoffs' && field.name === 'vendorId' ? option.label : option.short ?? option.label]));
  }
  const title = view.title ?? def.label;
  const isCutoff = entity === 'vendorCutoffs' && !view.formFields;
  const canViewReadiness = entity === 'vendors' && user.permissions.includes('picklist.issue');
  const searchForm = <LiveSearch placeholder={isCutoff ? 'Cari nama atau kode supplier' : `Cari ${def.label.toLowerCase()}`} />;

  const table = <MasterTable def={def} entity={entity} rows={data} options={options} refLabels={refLabels} listFieldNames={view.listFields}
    canViewReadiness={canViewReadiness} embedded={Boolean(view.layout)}
    toolbarHeading={isCutoff ? <>
      <h2 className="text-lg font-bold">Pengaturan cutoff supplier</h2>
      <p className="mt-1 text-sm text-ink-muted">{meta.total} jadwal{search ? ` untuk pencarian “${search}”` : ''} · klik Ubah untuk mengedit lewat drawer.</p>
    </> : undefined}
    toolbar={searchForm} footer={<Pagination meta={meta} />} />;

  return <>
    <PageHeader
      crumbs={[{ label: view.section ?? 'Master Data' }, { label: title }]}
      title={title}
      description={view.description ?? `${meta.total} ${def.label.toLowerCase()} terdaftar — ${def.description.toLowerCase()}`}
      actions={view.layout ? undefined : isCutoff ? <Link href="#cutoff-settings" className="inline-flex h-11 items-center gap-2 rounded-full border border-line px-5 text-sm font-semibold hover:border-ink">
        <Search className="size-4" aria-hidden />Cari / ubah jadwal
      </Link> : canViewReadiness ? <Link href="/suppliers/readiness" className="inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-full border border-line px-5 text-sm font-semibold hover:border-ink"><ClipboardCheck className="size-4" aria-hidden />Kesiapan Supplier</Link> : undefined}
    />
    {view.intro}
    {view.layout ? view.layout(table, searchForm)
      : <Reveal><section id={isCutoff ? 'cutoff-settings' : undefined} className="scroll-mt-6">{table}</section></Reveal>}
  </>;
}
