import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Int, NVarChar } from 'mssql';
import { and, asc, eq, inArray, orderQueues, orderStandards, parts, vendorCutoffs, vendorParts, vendors, type Database, type Transaction } from '@ares/db';
import { buildUpdateSchema, stagingMasterDef, supplierStandardsSchema, type SupplierReference, type SupplierOrderStandard, type StagingMasterEntity, type StagingMasterList } from '@ares/contracts';
import { normalizeSapPart, normalizeSapVendor } from '@ares/domain';
import { InjectDb } from '../db/db.module';
import { MasterService, type MasterActor } from '../master/master.service';
import { StagingDbService } from './staging-db.service';
import { writeAudit } from '../common/audit';

type Source = {
  id: string; supplierId: string; material: string; name: string; address: string | null; deleted: string | null;
  uom: string | null; partNoDash: string | null; backNo: string | null; boxType: string | null;
  qtyPerBox: number | null; rack: string | null; vendorName: string; partName: string;
  vendorDeleted: string | null; partDeleted: string | null;
};
const SOURCES: Record<StagingMasterEntity, string> = {
  vendors: `SELECT RTRIM(CHR_SUPPLIER_ID) AS id, RTRIM(CHR_SUPPLIER_ID) AS supplierId,
    CHR_SUPPLIER_NAME AS name, CHR_SUPPLIER_ADDR AS address, CHR_DEL_FLAG AS deleted
    FROM dbo.TM_VENDOR WHERE NULLIF(RTRIM(CHR_SUPPLIER_ID), '') IS NOT NULL`,
  parts: `SELECT RTRIM(CHR_PART_NO) AS id, RTRIM(CHR_PART_NO) AS material,
    CHR_PART_NAME AS name, CHR_PART_UOM AS uom, CHR_PART_NO_DASH AS partNoDash,
    CHR_BACK_NO AS backNo, CHR_BOX_TYPE AS boxType, INT_QTY_PER_BOX AS qtyPerBox, CHR_FLAG_DELETE AS deleted
    FROM dbo.TM_PARTS WHERE NULLIF(RTRIM(CHR_PART_NO), '') IS NOT NULL`,
  vendorParts: `SELECT DISTINCT CONCAT(RTRIM(VP.CHR_SUPPLIER_ID), '|', RTRIM(VP.CHR_PART_NO)) AS id,
    RTRIM(VP.CHR_SUPPLIER_ID) AS supplierId, RTRIM(VP.CHR_PART_NO) AS material,
    RTRIM(V.CHR_SUPPLIER_NAME) AS vendorName, RTRIM(P.CHR_PART_NAME) AS partName,
    COALESCE(NULLIF(RTRIM(K.CHR_PART_NO_DASH), ''), NULLIF(RTRIM(P.CHR_PART_NO_DASH), ''), RTRIM(P.CHR_PART_NO)) AS partNoDash,
    RTRIM(P.CHR_PART_UOM) AS uom, V.CHR_DEL_FLAG AS vendorDeleted, P.CHR_FLAG_DELETE AS partDeleted,
    COALESCE(NULLIF(RTRIM(K.CHR_BACK_NO), ''), NULLIF(RTRIM(P.CHR_BACK_NO), '')) AS backNo,
    COALESCE(CASE WHEN P.INT_QTY_PER_BOX > 0 THEN P.INT_QTY_PER_BOX END, CASE WHEN K.INT_QTY_PER_BOX > 0 THEN K.INT_QTY_PER_BOX END) AS qtyPerBox,
    COALESCE(NULLIF(RTRIM(K.CHR_BOX_TYPE), ''), NULLIF(RTRIM(P.CHR_BOX_TYPE), '')) AS boxType,
    NULLIF(RTRIM(K.CHR_RAKNO), '') AS rack
    FROM dbo.TM_VENDOR_PARTS VP
    INNER JOIN dbo.TM_VENDOR V ON V.CHR_SUPPLIER_ID = VP.CHR_SUPPLIER_ID
    INNER JOIN dbo.TM_PARTS P ON P.CHR_PART_NO = VP.CHR_PART_NO
    OUTER APPLY (SELECT TOP (1) * FROM dbo.TM_KANBAN K
      WHERE K.CHR_KANBAN_TYPE = 'S' AND K.CHR_WC_VENDOR = VP.CHR_SUPPLIER_ID AND K.CHR_PART_NO = VP.CHR_PART_NO
        AND ISNULL(RTRIM(K.CHR_FLAG_DELETE), '') IN ('', '0') AND K.INT_QTY_PER_BOX > 0
      ORDER BY K.INT_KANBAN_NO) K`,
};
const active = (flag: string | null) => ['', '0'].includes(flag?.trim() ?? '');
const text = (value: string | null) => value?.trim() || null;

@Injectable()
export class StagingMasterService {
  constructor(private readonly staging: StagingDbService, @InjectDb() private readonly db: Database) {}

  private async all(entity: StagingMasterEntity) {
    const result = await this.read(entity, '', 1, 10001);
    if (result.meta.total > 10000) throw new BadRequestException('Pilihan master melebihi 10.000 baris. Persempit sumber master terlebih dahulu.');
    return result.rows;
  }

  async supplierReferences(): Promise<SupplierReference[]> {
    const rows = (await this.all('vendors')).filter(row => active(row.deleted));
    const local = rows.length ? await this.db.select({ id: vendors.id, code: vendors.sapVendorNo }).from(vendors)
      .where(inArray(vendors.sapVendorNo, rows.map(row => row.supplierId))) : [];
    return rows.map(row => ({ value: `SAP:${row.supplierId}`, code: row.supplierId, name: row.name.trim(),
      label: `${row.supplierId} — ${row.name.trim()}`, key: local.find(v => v.code === row.supplierId)?.id.toString() }));
  }

  async preparePoReferences(code: string, materials: string[]) {
    const rawVendor = (await this.read('vendors', '', 1, 1, code)).rows[0];
    if (!rawVendor || !active(rawVendor.deleted)) throw new BadRequestException(`Supplier ${code} tidak tersedia/aktif di staging.`);
    const rawParts = await Promise.all(materials.map(async material => {
      const row = (await this.read('parts', '', 1, 1, material)).rows[0];
      if (!row || !active(row.deleted)) throw new BadRequestException(`Material ${material} tidak tersedia/aktif di staging.`);
      return row;
    }));
    return this.db.transaction(async tx => {
      const vendor = await this.linkVendor(tx, rawVendor);
      const linked = [];
      for (const raw of rawParts) {
        const values = { ...normalizeSapPart(raw), source: 'SAP' as const };
        const [existing] = await tx.select().from(parts).where(eq(parts.sapMaterialNo, values.sapMaterialNo));
        const [clash] = await tx.select({ id: parts.id }).from(parts).where(eq(parts.partNo, values.partNo));
        if (clash && clash.id !== existing?.id) throw new ConflictException('Nomor part sudah dipakai material lain di ARES.');
        if (existing) await tx.update(parts).set(values).where(eq(parts.id, existing.id));
        else await tx.insert(parts).values(values);
        linked.push((await tx.select().from(parts).where(eq(parts.sapMaterialNo, values.sapMaterialNo)))[0]!);
      }
      return { vendor, parts: linked };
    });
  }

  async prepareOutboundReferences(code: string, material: string) {
    const [pair, supplier] = await Promise.all([
      this.read('vendorParts', '', 1, 1, `${code}|${material}`),
      this.read('vendors', '', 1, 1, code),
    ]);
    const row = pair.rows[0];
    const vendor = supplier.rows[0];
    if (!row || !vendor || !active(row.partDeleted) || !active(row.vendorDeleted) || !active(vendor.deleted))
      throw new BadRequestException('Part ini atau suppliernya tidak aktif di master SAP.');
    return this.db.transaction(tx => this.linkPair(tx, row, vendor, undefined, true));
  }

  private async linkVendor(tx: Transaction, raw: Source) {
    const values = { ...normalizeSapVendor(raw), source: 'SAP' as const };
    await tx.insert(vendors).values(values).onDuplicateKeyUpdate({ set: values });
    return (await tx.select().from(vendors).where(eq(vendors.sapVendorNo, values.sapVendorNo)))[0]!;
  }

  private async linkPair(tx: Transaction, row: Source, rawVendor: Source, usesKanban?: boolean, allowIncompletePackaging = false) {
    const vendor = await this.linkVendor(tx, rawVendor);
    const values = { ...normalizeSapPart({ ...row, name: row.partName, deleted: row.partDeleted }), source: 'SAP' as const };
    const [existing] = await tx.select().from(parts).where(eq(parts.sapMaterialNo, values.sapMaterialNo));
    const [clash] = await tx.select({ id: parts.id }).from(parts).where(eq(parts.partNo, values.partNo));
    if (clash && clash.id !== existing?.id) throw new ConflictException('Nomor part sudah dipakai material lain di ARES.');
    if (existing) await tx.update(parts).set(values).where(eq(parts.id, existing.id));
    else await tx.insert(parts).values(values);
    const part = (await tx.select().from(parts).where(eq(parts.sapMaterialNo, values.sapMaterialNo)))[0]!;
    const where = and(eq(vendorParts.vendorId, vendor.id), eq(vendorParts.partId, part.id));
    const [current] = await tx.select().from(vendorParts).where(where).for('update');
    const mode = usesKanban ?? current?.usesKanban ?? true;
    if (mode && !allowIncompletePackaging && (!(row.qtyPerBox! > 0) || !text(row.backNo))) throw new BadRequestException(`${values.partNo}: lengkapi qty dan back number di Kanban terlebih dahulu.`);
    const pair = { vendorId: vendor.id, partId: part.id, source: 'SAP' as const, usesKanban: mode,
      qtyPerBox: mode ? Math.max(0, row.qtyPerBox ?? 0) : 1, backNo: text(row.backNo) ?? (mode ? '' : '-'), rack: text(row.rack), boxType: text(row.boxType),
      isActive: active(row.vendorDeleted) && active(row.partDeleted) };
    await tx.insert(vendorParts).values(pair).onDuplicateKeyUpdate({ set: pair });
    return (await tx.select({ id: vendorParts.id }).from(vendorParts).where(where))[0]!.id;
  }

  async saveCutoff(id: number | null, body: Record<string, unknown>, actor: MasterActor) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Data jadwal tidak valid.');
    const existing = id ? (await this.db.select({ vendorId: vendorCutoffs.vendorId }).from(vendorCutoffs).where(eq(vendorCutoffs.id, id)))[0] : null;
    const value = String(body.vendorId ?? existing?.vendorId ?? '');
    if (!value.startsWith('SAP:') && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))) throw new BadRequestException('Pilih supplier yang tersedia di staging.');
    const code = value.startsWith('SAP:') ? value.slice(4) : (await this.db.select({ code: vendors.sapVendorNo }).from(vendors).where(eq(vendors.id, Number(value))))[0]?.code;
    if (!code) throw new BadRequestException('Pilih supplier yang tersedia di staging.');
    const raw = (await this.read('vendors', '', 1, 1, code)).rows[0];
    if (!raw || !active(raw.deleted)) throw new BadRequestException('Supplier tidak tersedia/aktif di staging.');
    return this.db.transaction(async tx => {
      const vendor = await this.linkVendor(tx, raw);
      const service = new MasterService(tx as unknown as Database);
      return id ? service.update('vendorCutoffs', id, { ...body, vendorId: vendor.id }, actor)
        : service.create('vendorCutoffs', { ...body, vendorId: vendor.id }, actor);
    });
  }

  async listCutoffs(search = '', page = 1) {
    const suppliers = await this.supplierReferences();
    const query = search.trim().toLocaleLowerCase('id-ID');
    const matched = suppliers.filter(s => !query || s.label.toLocaleLowerCase('id-ID').includes(query));
    const localIds = matched.flatMap(s => s.key ? [Number(s.key)] : []);
    const all = localIds.length ? await this.db.select().from(vendorCutoffs).where(inArray(vendorCutoffs.vendorId, localIds)).orderBy(asc(vendorCutoffs.vendorId), asc(vendorCutoffs.id)) : [];
    const totalPages = Math.max(1, Math.ceil(all.length / 25));
    const current = Math.min(Math.max(1, page), totalPages);
    return { data: all.slice((current - 1) * 25, current * 25).map(row => ({ ...row, id: String(row.id),
      vendorId: suppliers.find(s => s.key === String(row.vendorId))!.value })),
      meta: { page: current, perPage: 25, total: all.length, totalPages }, options: { vendors: suppliers } };
  }

  async queuePackaging(plantId: number | undefined, vendorId?: number) {
    const pairs = await this.db.selectDistinct({ id: vendorParts.id }).from(vendorParts)
      .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id))
      .leftJoin(orderQueues, and(eq(orderQueues.vendorPartId, vendorParts.id), eq(orderQueues.status, 'OPEN')))
      .where(and(plantId == null ? undefined : eq(vendors.plantId, plantId),
        vendorId == null ? eq(orderQueues.status, 'OPEN') : eq(vendorParts.vendorId, vendorId)));
    return this.orderPackaging(this.db, pairs.map(p => p.id), plantId);
  }

  async orderPackaging(db: Database | Transaction = this.db, ids?: number[], plantId?: number) {
    const result: Record<number, { qtyPerBox: number; backNo: string }> = {};
    if (ids && !ids.length) return result;
    const pairs = await db.select({ id: vendorParts.id, usesKanban: vendorParts.usesKanban,
      code: vendors.sapVendorNo, material: parts.sapMaterialNo }).from(vendorParts)
      .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id)).innerJoin(parts, eq(vendorParts.partId, parts.id))
      .where(and(ids ? inArray(vendorParts.id, ids) : undefined, plantId == null ? undefined : eq(vendors.plantId, plantId)));
    if (!pairs.length) return result;
    const pool = await this.staging.connect();
    for (let start = 0; start < pairs.length; start += 500) {
      const batch = pairs.slice(start, start + 500);
      const request = pool.request();
      const keys = batch.map((pair, i) => {
        request.input('key' + i, NVarChar(80), pair.code + '|' + pair.material);
        return '@key' + i;
      });
      const rows = (await request.query<{ id: string; qtyPerBox: number | null; backNo: string | null }>(
        'WITH source AS (' + SOURCES.vendorParts + ') SELECT id, qtyPerBox, backNo FROM source WHERE id IN (' +
        keys.join(',') + ") AND ISNULL(RTRIM(partDeleted), '') IN ('', '0') AND ISNULL(RTRIM(vendorDeleted), '') IN ('', '0')"
      )).recordset;
      const byKey = new Map(rows.map(row => [row.id, row]));
      for (const pair of batch) {
        const row = byKey.get(pair.code + '|' + pair.material);
        const qty = Number(row?.qtyPerBox);
        result[pair.id] = {
          qtyPerBox: !row ? 0 : !pair.usesKanban ? 1 : Number.isSafeInteger(qty) && qty > 0 ? qty : 0,
          backNo: text(row?.backNo ?? null) ?? '',
        };
      }
    }
    return result;
  }

  async standardOptions(): Promise<SupplierOrderStandard[]> {
    const [supplierRows, pairRows] = await Promise.all([this.all('vendors'), this.all('vendorParts')]);
    const stored = await this.db.select({ code: vendors.sapVendorNo, material: parts.sapMaterialNo,
      qty: orderStandards.standardKanban, active: orderStandards.isActive, usesKanban: vendorParts.usesKanban })
      .from(vendorParts).innerJoin(vendors, eq(vendorParts.vendorId, vendors.id)).innerJoin(parts, eq(vendorParts.partId, parts.id))
      .leftJoin(orderStandards, eq(orderStandards.vendorPartId, vendorParts.id));
    return supplierRows.filter(v => active(v.deleted)).map(v => ({ id: v.supplierId, name: v.name.trim(), sapVendorNo: v.supplierId,
      parts: pairRows.filter(p => p.supplierId === v.supplierId && active(p.partDeleted) && active(p.vendorDeleted)).map(p => {
        const local = stored.find(s => s.code === p.supplierId && s.material === p.material);
        return { id: p.id, partNo: p.partNoDash ?? p.material, partName: p.partName, backNo: p.backNo ?? '',
          qtyPerKanban: p.qtyPerBox ?? 0, uom: p.uom ?? '', usesKanban: local?.usesKanban ?? true,
          standardKanban: local?.active ? local.qty : null };
      }) }));
  }

  async listStandards(search = '', page = 1): Promise<StagingMasterList> {
    const source = (await this.all('vendorParts')).filter(p => active(p.partDeleted) && active(p.vendorDeleted));
    const stored = await this.db.select({ id: orderStandards.id, vendorPartId: vendorParts.id,
      standardKanban: orderStandards.standardKanban, isActive: orderStandards.isActive,
      code: vendors.sapVendorNo, material: parts.sapMaterialNo })
      .from(orderStandards).innerJoin(vendorParts, eq(orderStandards.vendorPartId, vendorParts.id))
      .innerJoin(vendors, eq(vendorParts.vendorId, vendors.id)).innerJoin(parts, eq(vendorParts.partId, parts.id));
    const query = search.trim().toLocaleLowerCase('id-ID');
    const rows = stored.flatMap(row => {
      const pair = source.find(p => p.supplierId === row.code && p.material === row.material);
      if (!pair) return [];
      const label = `${pair.vendorName} (${pair.supplierId}) — ${pair.partNoDash ?? pair.material} · ${pair.partName}`;
      return !query || label.toLocaleLowerCase('id-ID').includes(query) ? [{ ...row, label }] : [];
    }).sort((a, b) => a.label.localeCompare(b.label, 'id-ID'));
    const totalPages = Math.max(1, Math.ceil(rows.length / 25));
    const current = Math.min(Math.max(1, page), totalPages);
    return { data: rows.slice((current - 1) * 25, current * 25).map(row => ({ id: String(row.id),
      vendorPartId: row.vendorPartId, standardKanban: row.standardKanban, isActive: row.isActive })),
      options: { vendorParts: rows.map(row => ({ value: row.vendorPartId, label: row.label })) },
      meta: { page: current, perPage: 25, total: rows.length, totalPages } };
  }

  async saveStandards(body: unknown, actor: MasterActor) {
    const parsed = supplierStandardsSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException('Pilih supplier dan isi standar berupa bilangan bulat minimal 0.');
    const { vendorId: code, lines } = parsed.data;
    const raw = (await this.read('vendors', '', 1, 1, code)).rows[0];
    if (!raw || !active(raw.deleted)) throw new BadRequestException('Supplier tidak aktif di staging.');
    const source = (await this.all('vendorParts')).filter(p => p.supplierId === code && active(p.partDeleted) && active(p.vendorDeleted));
    if (lines.some(line => !source.some(p => p.id === line.vendorPartId))) throw new BadRequestException('Ada part yang tidak aktif atau bukan milik supplier.');
    return this.db.transaction(async tx => {
      const vendor = await this.linkVendor(tx, raw);
      const mapped = [];
      let untouched = 0;
      for (const line of lines) {
        const pair = source.find(p => p.id === line.vendorPartId)!;
        if (line.standardKanban === null) {
          const [existing] = await tx.select({ id: vendorParts.id }).from(vendorParts)
            .innerJoin(parts, eq(vendorParts.partId, parts.id))
            .where(and(eq(vendorParts.vendorId, vendor.id), eq(parts.sapMaterialNo, pair.material)));
          if (existing) mapped.push({ vendorPartId: existing.id, standardKanban: null });
          else untouched++;
        } else mapped.push({ vendorPartId: await this.linkPair(tx, pair, raw), standardKanban: line.standardKanban });
      }
      const result = mapped.length ? await new MasterService(tx as unknown as Database).saveOrderStandards({ vendorId: vendor.id, lines: mapped }, actor)
        : { saved: 0, inactive: 0, unchanged: 0 };
      return { ...result, unchanged: result.unchanged + untouched };
    });
  }

  private async read(entity: StagingMasterEntity, search: string, page: number, perPage: number, key: string | null = null) {
    try {
      const pool = await this.staging.connect();
      const q = search.trim().slice(0, 100);
      const columns = entity === 'vendors' ? ['supplierId', 'name'] : entity === 'parts'
        ? ['material', 'partNoDash', 'name'] : ['supplierId', 'vendorName', 'material', 'partNoDash', 'partName', 'backNo', 'rack'];
      const source = `WITH source AS (${SOURCES[entity]}), filtered AS (SELECT * FROM source
        WHERE (@key IS NULL OR id = @key) AND (@search IS NULL OR ${columns.map(c => `${c} COLLATE Latin1_General_100_CI_AS LIKE @search ESCAPE '~'`).join(' OR ')})) `;
      const request = () => pool.request().input('key', NVarChar(80), key)
        .input('search', NVarChar(202), q ? `%${q.replace(/[~%_\[]/g, '~$&')}%` : null);
      const total = Number((await request().query<{ total: number }>(source + 'SELECT COUNT_BIG(*) AS total FROM filtered')).recordset[0]?.total ?? 0);
      const totalPages = Math.max(1, Math.ceil(total / perPage));
      const current = Math.min(Math.max(1, Math.floor(page) || 1), totalPages);
      const order = entity === 'vendors' ? 'name, id' : entity === 'parts' ? 'COALESCE(NULLIF(RTRIM(partNoDash), \'\'), material), id' : 'vendorName, supplierId, material';
      const rows = total ? (await request().input('offset', Int, (current - 1) * perPage).input('limit', Int, perPage)
        .query<Source>(source + `SELECT * FROM filtered ORDER BY ${order} OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`)).recordset : [];
      return { rows, meta: { page: current, perPage, total, totalPages } };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new ServiceUnavailableException('Master staging SAP tidak dapat dibaca. Periksa koneksi staging; data lokal tidak digunakan sebagai pengganti.');
    }
  }

  async list(entity: StagingMasterEntity, search = '', page = 1, perPage = 25): Promise<StagingMasterList> {
    const { rows, meta } = await this.read(entity, search, page, perPage);
    if (!rows.length) return { data: [], meta, options: {} };
    if (entity === 'parts') return { data: rows.map(row => ({ id: row.id, ...normalizeSapPart(row) })), meta, options: {} };
    const ids = [...new Set(rows.map(row => row.supplierId))];
    const localVendors = await this.db.select().from(vendors).where(inArray(vendors.sapVendorNo, ids));
    if (entity === 'vendors') return {
      data: rows.map(row => {
        const local = localVendors.find(v => v.sapVendorNo === row.supplierId);
        const settings = Object.fromEntries(stagingMasterDef('vendors').fields.filter(f => !f.readOnly).map(f => [f.name, local?.[f.name as keyof typeof local] ?? null]));
        return { ...settings, id: row.id, ...normalizeSapVendor(row) };
      }), meta, options: {},
    };
    const localParts = await this.db.select({ id: parts.id, material: parts.sapMaterialNo }).from(parts).where(inArray(parts.sapMaterialNo, rows.map(row => row.material)));
    const localPairs = localVendors.length && localParts.length ? await this.db.select().from(vendorParts).where(and(
      inArray(vendorParts.vendorId, localVendors.map(v => v.id)), inArray(vendorParts.partId, localParts.map(p => p.id)),
    )) : [];
    return {
      data: rows.map(row => {
        const vendor = localVendors.find(v => v.sapVendorNo === row.supplierId);
        const part = localParts.find(p => p.material === row.material);
        const local = localPairs.find(pair => pair.vendorId === vendor?.id && pair.partId === part?.id);
        return { id: row.id, vendorId: row.supplierId, partId: row.material, usesKanban: local?.usesKanban ?? true,
          poItemDefaultId: local?.poItemDefaultId ?? null, qtyPerBox: local?.usesKanban === false ? 1 : row.qtyPerBox,
          backNo: text(row.backNo), rack: text(row.rack), boxType: text(row.boxType),
          isActive: active(row.vendorDeleted) && active(row.partDeleted) };
      }), meta, options: {
        vendors: rows.map(row => ({ value: row.supplierId, label: `${row.supplierId} — ${row.vendorName}` })),
        parts: rows.map(row => ({ value: row.material, label: `${row.partNoDash} — ${row.partName}` })),
      },
    };
  }

  async update(entity: StagingMasterEntity, key: string, body: unknown, actor: MasterActor) {
    if (entity === 'parts') throw new BadRequestException('Identitas part mengikuti staging SAP.');
    const allowed = stagingMasterDef(entity).fields.filter(f => !f.readOnly).map(f => f.name);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !allowed.includes(k))) {
      throw new BadRequestException('Hanya pengaturan operasional ARES yang dapat diubah.');
    }
    const parsed = buildUpdateSchema(entity).safeParse(body);
    if (!parsed.success) throw new BadRequestException('Pengaturan master tidak valid.');
    const raw = (await this.read(entity, '', 1, 1, key)).rows[0];
    if (!raw) throw new NotFoundException('Data tidak ditemukan di staging SAP.');
    const vendorSource = entity === 'vendors' ? raw : (await this.read('vendors', '', 1, 1, raw.supplierId)).rows[0];
    const partSource = entity === 'vendorParts' ? (await this.read('parts', '', 1, 1, raw.material)).rows[0] : null;
    if (!vendorSource || (entity === 'vendorParts' && !partSource)) throw new NotFoundException('Identitas master tidak lengkap di staging.');
    return this.db.transaction(async tx => {
      const vendorValues = { ...normalizeSapVendor(vendorSource), source: 'SAP' as const };
      await tx.insert(vendors).values(vendorValues).onDuplicateKeyUpdate({ set: vendorValues });
      const [vendor] = await tx.select().from(vendors).where(eq(vendors.sapVendorNo, vendorValues.sapVendorNo));
      let id = vendor!.id;
      if (entity === 'vendorParts' && partSource) {
        const partValues = { ...normalizeSapPart(partSource), source: 'SAP' as const };
        const [clash] = await tx.select({ id: parts.id }).from(parts).where(eq(parts.partNo, partValues.partNo));
        const [existing] = await tx.select().from(parts).where(eq(parts.sapMaterialNo, partValues.sapMaterialNo));
        if (clash && clash.id !== existing?.id) throw new ConflictException('Nomor part sudah dipakai material lain di ARES.');
        if (existing) await tx.update(parts).set(partValues).where(eq(parts.id, existing.id));
        else await tx.insert(parts).values(partValues);
        const [part] = await tx.select().from(parts).where(eq(parts.sapMaterialNo, partValues.sapMaterialNo));
        const [current] = await tx.select().from(vendorParts).where(and(eq(vendorParts.vendorId, id), eq(vendorParts.partId, part!.id))).for('update');
        const usesKanban = parsed.data.usesKanban ?? current?.usesKanban ?? true;
        if (usesKanban && (!raw.qtyPerBox || !text(raw.backNo))) throw new BadRequestException('Lengkapi qty dan back number di Kanban terlebih dahulu.');
        const values = { vendorId: id, partId: part!.id, source: 'SAP' as const,
          qtyPerBox: usesKanban ? raw.qtyPerBox! : 1, backNo: text(raw.backNo) ?? '-',
          rack: text(raw.rack), boxType: text(raw.boxType), isActive: active(raw.vendorDeleted) && active(raw.partDeleted) };
        await tx.insert(vendorParts).values(values).onDuplicateKeyUpdate({ set: values });
        id = (await tx.select({ id: vendorParts.id }).from(vendorParts).where(and(eq(vendorParts.vendorId, vendor!.id), eq(vendorParts.partId, part!.id))))[0]!.id;
      }
      await writeAudit(tx, entity, id, 'STAGING_MASTER_LINK', actor.userId, null, { stagingKey: key });
      return new MasterService(tx as unknown as Database).update(entity, id, parsed.data, actor);
    });
  }
}
