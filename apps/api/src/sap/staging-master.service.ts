import { BadRequestException, ConflictException, HttpException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Int, NVarChar } from 'mssql';
import { and, eq, inArray, parts, vendorParts, vendors, type Database } from '@ares/db';
import { buildUpdateSchema, stagingMasterDef, type StagingMasterEntity, type StagingMasterList } from '@ares/contracts';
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
    COALESCE(K.INT_QTY_PER_BOX, NULLIF(P.INT_QTY_PER_BOX, 0)) AS qtyPerBox,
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
        if (usesKanban && (!raw.qtyPerBox || !text(raw.backNo))) throw new BadRequestException('Lengkapi qty dan back number di Create Kanban terlebih dahulu.');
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
