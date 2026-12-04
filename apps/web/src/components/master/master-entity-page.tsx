import Link from 'next/link';
import { notFound, unstable_rethrow } from 'next/navigation';
import { ChevronLeft, ChevronRight, ClipboardCheck, Search } from 'lucide-react';
import { getEntityDef, isMasterEntity, isStagingMasterEntity, stagingMasterDef, type StagingMasterList, type MasterEntity } from '@ares/contracts';
import { getMasterOptions, listMaster } from '@/lib/queries';
import { PageHeader } from '@/components/ui/page-header';
import { Reveal } from '@/components/motion/reveal';
import { getSessionUser } from '@/lib/session';
import { MasterTable } from './master-table';
import { CutoffSearch } from './cutoff-search';
import { apiFetch, ApiRequestError } from '@/lib/api';
import { Card } from '@/components/ui/card';
import type { RefOptions } from './master-form';

type View = { path?: string; section?: string; title?: string; description?: string; listFields?: string[]; formFields?: string[]; allowCreate?: boolean; intro?: React.ReactNode };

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
  const page = Math.max(1, Math.floor(Number(sp.page ?? 1)) || 1);
  const search = sp.q?.trim() || undefined;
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
  const path = view.path ?? `/master/${entity}`;
  const title = view.title ?? def.label;
  const isCutoff = entity === 'vendorCutoffs' && !view.formFields;
  const canViewReadiness = entity === 'vendors' && user.permissions.includes('picklist.issue');
  const searchForm = isCutoff ? <CutoffSearch query={search ?? ''} /> : <form action={path} className="flex flex-wrap items-center gap-2">
    <div className="relative min-w-0 flex-1">
      <Search className="pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2 text-ink-muted" strokeWidth={1.8} aria-hidden />
      <input type="search" name="q" defaultValue={search ?? ''} key={search ?? ''}
        placeholder={`Cari ${def.label.toLowerCase()}`}
        aria-label={`Cari ${def.label}`}
        className="h-11 w-full min-w-0 rounded-full border border-line bg-card pl-11 pr-4 text-[14px] outline-none transition-colors duration-200 placeholder:text-ink-muted focus:border-line-strong sm:w-72" />
    </div>
  </form>;

  return <>
    <PageHeader
      crumbs={[{ label: view.section ?? 'Master Data' }, { label: title }]}
      title={title}
      description={view.description ?? `${meta.total} ${def.label.toLowerCase()} terdaftar — ${def.description.toLowerCase()}`}
      actions={isCutoff ? <Link href="#cutoff-settings" className="inline-flex h-11 items-center gap-2 rounded-full border border-line px-5 text-sm font-semibold hover:border-ink">
        <Search className="size-4" aria-hidden />Cari / ubah jadwal
      </Link> : canViewReadiness ? <div className="flex flex-wrap items-center gap-3">{searchForm}
        <Link href="/suppliers/readiness" className="inline-flex h-11 items-center gap-2 whitespace-nowrap rounded-full border border-line px-5 text-sm font-semibold hover:border-ink"><ClipboardCheck className="size-4" aria-hidden />Kesiapan Supplier</Link>
      </div> : searchForm}
    />
    {view.intro}
    <Reveal><section id={isCutoff ? 'cutoff-settings' : undefined} className="scroll-mt-6">
      <MasterTable def={def} entity={entity} rows={data} options={options} refLabels={refLabels} listFieldNames={view.listFields}
        canViewReadiness={canViewReadiness}
        toolbarHeading={isCutoff ? <>
          <h2 className="text-lg font-bold">Pengaturan cutoff supplier</h2>
          <p className="mt-1 text-sm text-ink-muted">{meta.total} jadwal{search ? ` untuk pencarian “${search}”` : ''} · klik Ubah untuk mengedit lewat drawer.</p>
        </> : undefined}
        toolbar={isCutoff ? searchForm : undefined} />
    </section></Reveal>
    {meta.totalPages > 1 ? <nav className="mt-5 flex items-center justify-between text-[14px]">
      <span className="text-ink-muted">Halaman {meta.page} dari {meta.totalPages}</span>
      <div className="flex gap-2">
        <PageLink path={path} page={meta.page - 1} disabled={meta.page <= 1} search={search} direction="prev">Sebelumnya</PageLink>
        <PageLink path={path} page={meta.page + 1} disabled={meta.page >= meta.totalPages} search={search} direction="next">Berikutnya</PageLink>
      </div>
    </nav> : null}
  </>;
}

function PageLink({ path, page, disabled, search, direction, children }: {
  path: string; page: number; disabled: boolean; search?: string; direction: 'prev' | 'next'; children: React.ReactNode;
}) {
  const Icon = direction === 'prev' ? ChevronLeft : ChevronRight;
  const content = <>{direction === 'prev' ? <Icon className="size-4" strokeWidth={2} aria-hidden /> : null}{children}{direction === 'next' ? <Icon className="size-4" strokeWidth={2} aria-hidden /> : null}</>;
  const className = 'inline-flex h-10 items-center gap-1.5 rounded-full border border-line bg-card px-4 font-medium transition-colors duration-200 hover:border-line-strong hover:bg-surface';
  if (disabled) return <span aria-disabled className={`${className} opacity-45`}>{content}</span>;
  const query = new URLSearchParams({ page: String(page) });
  if (search) query.set('q', search);
  return <Link href={`${path}?${query.toString()}`} className={className}>{content}</Link>;
}
