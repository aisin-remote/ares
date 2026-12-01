import 'reflect-metadata';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ConflictException, ForbiddenException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, auditLogs, closeDb, eq, getDb, parts, users, vendorParts, vendors } from '@ares/db';
import type { SapKanbanMasterRow } from '@ares/contracts';
import { SapKanbanService } from './sap-kanban.service';
import type { StagingDbService } from './staging-db.service';
import { MasterService } from '../master/master.service';
import { SapController } from './sap.controller';
import { PERMISSION_KEY } from '../auth/permissions.guard';
import * as previewRenderer from '../document/kanban-preview';

const staging = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  queries: [] as Array<{ sql: string; params: Record<string, unknown> }>,
  inserts: 0, commits: 0,
}));
vi.mock('mssql', () => {
  const request = () => {
    const params: Record<string, unknown> = {};
    return {
      input(name: string, _type: unknown, value: unknown) { params[name] = value; return this; },
      async query(command: string) {
        staging.queries.push({ sql: command, params: { ...params } });
        if (command.includes('WITH pairs AS')) {
          return { recordset: staging.rows.filter((row) =>
            (!params.supplierId || row.supplierId === params.supplierId) &&
            (!params.material || row.material === params.material),
          ).map((row) => ({ ...row })) };
        }
        if (command.includes('INSERT INTO dbo.TM_KANBAN')) {
          const row = staging.rows.find((row) => row.supplierId === params.supplier && row.material === params.part)!;
          row.kanbanId = 601;
          row.qty = params.qty;
          row.backNo = params.back;
          row.rack = params.rack;
          row.boxType = params.box;
          staging.inserts++;
          return { recordset: [{ kanbanId: 601 }] };
        }
        if (command.includes('UPDATE dbo.TM_KANBAN')) {
          const row = staging.rows.find((row) => row.kanbanId === params.id)!;
          row.qty = params.qty;
          if (params.back !== undefined) row.backNo = params.back;
          if (params.rack !== undefined) row.rack = params.rack;
          if (params.box !== undefined) row.boxType = params.box;
          return { recordset: [], rowsAffected: [1] };
        }
        throw new Error('SQL pengujian tidak dikenal');
      },
    };
  };
  return {
    Int: 'int', VarChar: (length: number) => length, NVarChar: (length: number) => length,
    ISOLATION_LEVEL: { SERIALIZABLE: 4 },
    Transaction: class {
      snapshot: typeof staging.rows = [];
      async begin() { this.snapshot = structuredClone(staging.rows); }
      request = request;
      async commit() { staging.commits++; }
      async rollback() { staging.rows = this.snapshot; }
    },
  };
});

const db = getDb();
const service = new SapKanbanService({ connect: async () => ({ request: () => {
  const params: Record<string, unknown> = {};
  return {
    input(name: string, _type: unknown, value: unknown) { params[name] = value; return this; },
    query: async (sql: string) => {
      staging.queries.push({ sql, params: { ...params } });
      const search = params.search ? String(params.search).slice(1, -1).replace(/~(.)/g, '$1').toLowerCase() : '';
      const rows = staging.rows.filter((row) =>
        (!params.supplierId || row.supplierId === params.supplierId) && (!params.material || row.material === params.material)
        && (!search || [row.supplierId, row.supplierName, row.material, row.partNo, row.partName, row.backNo]
          .some(value => String(value ?? '').toLowerCase().includes(search))));
      if (sql.includes('COUNT_BIG(*)')) return { recordset: [{ total: rows.length }] };
      const sorted = [...rows].sort((a, b) => {
        for (const key of ['supplierName', 'supplierId', 'material', 'kanbanId']) {
          const order = typeof a[key] === 'number' && typeof b[key] === 'number'
            ? Number(a[key]) - Number(b[key]) : String(a[key] ?? '').localeCompare(String(b[key] ?? ''));
          if (order) return order;
        }
        return 0;
      });
      const offset = Number(params.offset ?? 0);
      return { recordset: structuredClone(sorted.slice(offset, offset + Number(params.limit ?? 50001))) };
    },
  };
} }) } as unknown as StagingDbService, db);
const stamp = Date.now().toString().slice(-6);
const supplierId = `K${stamp}`, material = `KM${stamp}`;
let userId: number;
let vendorId: number;
let partId: number;
const input = (qty: number, expectedQty: number | null = null, kanbanId: number | null = null) =>
  ({ supplierId, material, qty, expectedQty, kanbanId, expectedBackNo: (staging.rows[0]?.backNo as string | null) ?? null });

beforeAll(async () => {
  userId = (await db.select({ id: users.id }).from(users).limit(1))[0]!.id;
  vendorId = (await db.insert(vendors).values({ sapVendorNo: supplierId, name: 'Supplier uji kanban', source: 'SAP' }).$returningId())[0]!.id;
  partId = (await db.insert(parts).values({ sapMaterialNo: material, partNo: material, name: 'Part uji kanban', source: 'SAP' }).$returningId())[0]!.id;
  const source: Omit<SapKanbanMasterRow, 'blockedReason'> = {
    kanbanId: null, supplierId, supplierName: 'Supplier uji kanban', material,
    partNo: material, partName: 'Part uji kanban', uom: 'PC', backNo: null,
    plant: '700', slocTo: 'WH70', locations: 'WH70', boxType: 'BX', rack: 'R1', qty: null,
  };
  staging.rows = [source];
});
afterAll(async () => {
  vi.restoreAllMocks();
  await db.delete(auditLogs).where(and(eq(auditLogs.entity, 'SAP.TM_KANBAN'), eq(auditLogs.entityId, `${supplierId}/${material}`)));
  await db.delete(vendorParts).where(eq(vendorParts.vendorId, vendorId));
  await db.delete(parts).where(eq(parts.id, partId));
  await db.delete(vendors).where(eq(vendors.id, vendorId));
  await closeDb();
});

describe('master kanban staging', () => {
  it('membaca atribut sumber, mencari supplier, dan tidak membuat data saat membuka daftar', async () => {
    const list = await service.list(supplierId);
    expect(list).toMatchObject({ total: 1, page: 1, rows: [{ supplierId, backNo: null, qty: null, blockedReason: null }] });
    expect((await service.list('tidak ditemukan')).total).toBe(0);
    expect(staging.inserts).toBe(0);
  });

  it('pagination dan pencarian dikerjakan SQL, termasuk halaman terakhir dan karakter wildcard literal', async () => {
    const original = staging.rows;
    try {
      staging.rows = Array.from({ length: 123 }, (_, i) => ({
        ...original[0], kanbanId: i + 1, material: `M${String(i).padStart(4, '0')}`,
        partName: i === 122 ? 'Part %_[~ khusus' : 'Part biasa',
      }));
      const result = await service.list('', 2);
      expect(result).toMatchObject({ total: 123, page: 2, totalPages: 3 });
      expect(result.rows).toHaveLength(50);
      expect(result.rows[0]?.material).toBe('M0050');
      expect(staging.queries.at(-1)?.params).toMatchObject({ offset: 50, limit: 50, search: null });
      expect(staging.queries.at(-1)?.sql).toContain('OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY');
      const countQuery = staging.queries.at(-2)!;
      expect(countQuery.sql).toContain('COUNT_BIG(*)');
      expect(countQuery.sql).not.toContain('TM_PARTS_SLOC');
      expect(await service.list('', 999)).toMatchObject({ total: 123, page: 3, rows: expect.any(Array) });
      expect((await service.list('', 999)).rows).toHaveLength(23);
      const matched = await service.list('%_[~', 999);
      expect(matched).toMatchObject({ total: 1, page: 1, totalPages: 1, rows: [{ material: 'M0122' }] });
      expect(staging.queries.at(-1)?.params.search).toBe('%~%~_~[~~%');
      expect((await service.list('part BIASA')).total).toBe(122);
      const calls = staging.queries.length;
      expect(await service.list('tidak ada', 999)).toEqual({ rows: [], page: 1, total: 0, totalPages: 1 });
      expect(staging.queries).toHaveLength(calls + 1);
    } finally { staging.rows = original; }
  });

  it('preview memakai isian draft tanpa menyimpan master, qty, audit, atau transaksi staging', async () => {
    const render = vi.spyOn(previewRenderer, 'renderKanbanPreview').mockResolvedValueOnce(Buffer.from('%PDF-1.7 preview'));
    const before = structuredClone(staging.rows);
    const commits = staging.commits;
    const inserts = staging.inserts;
    const auditBefore = await db.select().from(auditLogs).where(and(eq(auditLogs.entity, 'SAP.TM_KANBAN'), eq(auditLogs.entityId, `${supplierId}/${material}`)));
    const result = await service.preview({ ...input(8), backNo: 'TEST1' });
    expect(result.toString()).toContain('%PDF');
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ supplierId, material, backNo: null }), 8, 'TEST1', null);
    expect(staging.rows).toEqual(before);
    expect(staging.commits).toBe(commits);
    expect(staging.inserts).toBe(inserts);
    expect(await db.select().from(vendorParts).where(eq(vendorParts.vendorId, vendorId))).toHaveLength(0);
    expect(await db.select().from(auditLogs).where(and(eq(auditLogs.entity, 'SAP.TM_KANBAN'), eq(auditLogs.entityId, `${supplierId}/${material}`)))).toEqual(auditBefore);
    render.mockRestore();
    await expect(service.preview(input(8))).rejects.toThrow('Back number belum terisi');
    await expect(service.preview({ ...input(0), backNo: 'TEST1' })).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('preview PDF dibuka inline dan memerlukan izin master kanban', async () => {
    const preview = vi.spyOn(service, 'preview').mockResolvedValueOnce(Buffer.from('%PDF-1.7 preview'));
    const controller = new SapController(null as never, null as never, null as never, null as never, null as never, service, null as never);
    const file = await controller.previewKanban({ ...input(8), backNo: 'TEST1' });
    expect(file.getHeaders()).toMatchObject({ type: 'application/pdf', disposition: 'inline; filename="kanban-preview.pdf"' });
    expect(Reflect.getMetadata(PERMISSION_KEY, SapController.prototype.previewKanban)).toBe('sap.kanban.write');
    preview.mockRestore();
  });

  it('membuat master dengan ID staging, atribut otomatis, dan mengisi cache order ARES', async () => {
    await expect(service.save(input(24), userId)).rejects.toThrow('Back number belum terisi di TM_KANBAN');
    expect(await service.save({ ...input(24), backNo: 'BK1' }, userId)).toEqual({ kanbanId: 601, qty: 24, backNo: 'BK1', localUpdated: true });
    expect(staging.inserts).toBe(1);
    const command = staging.queries.find((query) => query.sql.includes('INSERT INTO dbo.TM_KANBAN'))!;
    expect(command.sql).toContain("VALUES ('S'");
    expect(command.params).toMatchObject({ qty: 24, supplier: supplierId, part: material, back: 'BK1', plant: '700', sloc: 'WH70' });
    const [vp] = await db.select().from(vendorParts).where(eq(vendorParts.vendorId, vendorId));
    expect(vp).toMatchObject({ qtyPerBox: 24, backNo: 'BK1', rack: 'R1', boxType: 'BX' });
  });

  it('mengubah hanya qty master yang sudah ada, mencatat user, dan memperbarui kemasan order berikutnya', async () => {
    await service.save(input(40, 24, 601), userId);
    const command = staging.queries.find((query) => query.sql.includes('UPDATE dbo.TM_KANBAN'))!;
    expect(command.sql.split('WHERE')[0]!.trim()).toBe('UPDATE dbo.TM_KANBAN SET INT_QTY_PER_BOX = @qty, CHR_BACK_NO = @back, CHR_RAKNO = @rack, CHR_BOX_TYPE = @box');
    expect(staging.rows[0]).toMatchObject({ qty: 40, backNo: 'BK1', rack: 'R1' });
    const [vp] = await db.select().from(vendorParts).where(eq(vendorParts.vendorId, vendorId));
    expect(vp?.qtyPerBox).toBe(40);
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.entity, 'SAP.TM_KANBAN'),
      eq(auditLogs.entityId, `${supplierId}/${material}`), eq(auditLogs.action, 'STAGING_KANBAN_QTY')));
    expect(audit.some((row) => row.userId === userId && (row.after as { qty: number }).qty === 40)).toBe(true);
  });

  it('menolak qty tidak valid, sumber yang tidak tersedia, serta perubahan bersamaan', async () => {
    for (const qty of [0, -1, 1.5, 2_147_483_648]) {
      await expect(service.save(input(qty, 40, 601), userId)).rejects.toBeInstanceOf(UnprocessableEntityException);
    }
    await expect(service.save({ ...input(50, 40, 601), material: 'UNKNOWN' }, userId)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.save(input(50, 24, 601), userId)).rejects.toBeInstanceOf(ConflictException);
    expect(staging.rows[0]!.qty).toBe(40);
  });

  it('retry setelah commit staging tetap memakai master yang sama dan menyelaraskan cache', async () => {
    vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('MySQL sementara tidak tersedia'));
    await expect(service.save(input(45, 40, 601), userId)).rejects.toThrow('Master kanban tersimpan di staging');
    expect(staging.rows[0]!.qty).toBe(45);
    expect(await service.save(input(45, 40, 601), userId)).toMatchObject({ qty: 45, localUpdated: true });
    expect(staging.inserts).toBe(1);
    const [vp] = await db.select().from(vendorParts).where(eq(vendorParts.vendorId, vendorId));
    expect(vp?.qtyPerBox).toBe(45);
  });

  it('retry create tidak membuat master ganda dan qty part tanpa kanban tetap per satuan', async () => {
    await db.update(vendorParts).set({ usesKanban: false, qtyPerBox: 1 }).where(eq(vendorParts.vendorId, vendorId));
    await service.save(input(45), userId);
    expect(staging.inserts).toBe(1);
    const [vp] = await db.select().from(vendorParts).where(eq(vendorParts.vendorId, vendorId));
    expect(vp).toMatchObject({ usesKanban: false, qtyPerBox: 1 });
  });

  it('API tambah supplier/part/vendor part ditutup dan penulisan kanban punya izin Admin tersendiri', async () => {
    const master = new MasterService(db);
    for (const entity of ['vendors', 'parts', 'vendorParts'] as const) {
      await expect(master.create(entity, {}, { userId, role: 'admin' })).rejects.toBeInstanceOf(ForbiddenException);
    }
    expect(Reflect.getMetadata(PERMISSION_KEY, SapController.prototype.saveKanban)).toBe('sap.kanban.write');
    expect(Reflect.getMetadata(PERMISSION_KEY, SapController.prototype.listKanban)).toBe('sap.kanban.write');
    expect(Reflect.getMetadata(PERMISSION_KEY, SapController.prototype.getKanban)).toBe('sap.kanban.write');
  });

  it('qty lama yang negatif dapat diperbaiki menjadi qty positif', async () => {
    staging.rows[0]!.qty = -1;
    expect(await service.save(input(10, -1, 601), userId)).toMatchObject({ qty: 10 });
    expect(staging.rows[0]!.qty).toBe(10);
  });

  it('halaman edit membaca identitas yang tepat dan menolak URL supplier, part, atau kanban yang tidak cocok', async () => {
    expect(await service.get(supplierId, material, 601)).toMatchObject({ kanbanId: 601, supplierId, material, qty: 10 });
    expect(await service.get(supplierId, material, null)).toMatchObject({ kanbanId: 601 });
    await expect(service.get('UNKNOWN', material, 601)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.get(supplierId, 'UNKNOWN', 601)).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.get(supplierId, material, 999)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('back number kosong tidak memblokir form, tetapi wajib diisi sebelum membuat master', async () => {
    staging.rows[0] = { ...staging.rows[0], kanbanId: null, qty: null, backNo: null };
    const insertsBefore = staging.inserts;
    expect((await service.list()).rows[0]).toMatchObject({ backNo: null, blockedReason: null });
    await expect(service.save(input(12), userId)).rejects.toThrow('Isi back number');
    for (const backNo of ['', '   ', '1234567']) {
      await expect(service.save({ ...input(12), backNo }, userId)).rejects.toBeInstanceOf(UnprocessableEntityException);
    }
    expect(staging.inserts).toBe(insertsBefore);
    await db.update(vendorParts).set({ usesKanban: true }).where(eq(vendorParts.vendorId, vendorId));
    const filled = { ...input(12), backNo: ' BN1234 ' };
    expect(await service.save(filled, userId)).toMatchObject({ qty: 12, backNo: 'BN1234' });
    expect(staging.rows[0]).toMatchObject({ backNo: 'BN1234', qty: 12 });
    expect(await service.save(filled, userId)).toMatchObject({ backNo: 'BN1234' });
    expect(staging.inserts).toBe(insertsBefore + 1);
    const [vp] = await db.select().from(vendorParts).where(eq(vendorParts.vendorId, vendorId));
    expect(vp).toMatchObject({ qtyPerBox: 12, backNo: 'BN1234' });
  });

  it('back number dan qty master yang sudah disimpan dapat diedit berulang kali', async () => {
    staging.rows[0]!.backNo = null;
    await service.save({ ...input(12, 12, 601), backNo: 'BN2' }, userId);
    expect(staging.rows[0]).toMatchObject({ backNo: 'BN2', qty: 12 });
    const command = staging.queries.at(-1)!;
    expect(command.sql).toContain('INT_QTY_PER_BOX = @qty, CHR_BACK_NO = @back');
    expect(await service.save({ ...input(12, 12, 601), backNo: 'OTHER' }, userId)).toMatchObject({ backNo: 'OTHER', qty: 12 });
    expect(await service.save({ ...input(15, 12, 601), backNo: 'BN3' }, userId)).toMatchObject({ backNo: 'BN3', qty: 15 });
    const [vp] = await db.select().from(vendorParts).where(eq(vendorParts.vendorId, vendorId));
    expect(vp).toMatchObject({ backNo: 'BN3', qtyPerBox: 15 });
  });

  it('menolak back number dari form lama tanpa mengubah staging atau cache', async () => {
    const commitsBefore = staging.commits;
    await expect(service.save({ ...input(20, 15, 601), expectedBackNo: 'OTHER', backNo: 'BN4' }, userId))
      .rejects.toBeInstanceOf(ConflictException);
    expect(staging.rows[0]).toMatchObject({ backNo: 'BN3', qty: 15 });
    expect(staging.commits).toBe(commitsBefore);
    const [vp] = await db.select().from(vendorParts).where(eq(vendorParts.vendorId, vendorId));
    expect(vp).toMatchObject({ backNo: 'BN3', qtyPerBox: 15 });
  });

  it('retry perubahan back number setelah commit menyelaraskan cache tanpa membuat master baru', async () => {
    const change = { ...input(18, 15, 601), backNo: 'BN4' };
    const insertsBefore = staging.inserts;
    vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('MySQL sementara tidak tersedia'));
    await expect(service.save(change, userId)).rejects.toThrow('tersimpan di staging');
    expect(staging.rows[0]).toMatchObject({ backNo: 'BN4', qty: 18 });
    expect(await service.save(change, userId)).toMatchObject({ backNo: 'BN4', qty: 18, localUpdated: true });
    expect(staging.inserts).toBe(insertsBefore);
    const [vp] = await db.select().from(vendorParts).where(eq(vendorParts.vendorId, vendorId));
    expect(vp).toMatchObject({ backNo: 'BN4', qtyPerBox: 18 });
  });

  it('preview mengikuti edit back number yang sudah ada tanpa menyimpan perubahan', async () => {
    const render = vi.spyOn(previewRenderer, 'renderKanbanPreview').mockResolvedValue(Buffer.from('%PDF-preview'));
    const commitsBefore = staging.commits;
    await service.preview({ ...input(20, 18, 601), backNo: 'DRAFT' });
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ backNo: 'BN4' }), 20, 'DRAFT', null);
    expect(staging.rows[0]).toMatchObject({ backNo: 'BN4', qty: 18 });
    expect(staging.commits).toBe(commitsBefore);
    render.mockRestore();
  });

  it('rak dan kemasan disimpan per kanban, cache mengikuti, dan form lama tidak menimpa perubahan', async () => {
    const rack = staging.rows[0]!.rack as string | null, box = staging.rows[0]!.boxType as string | null;
    await service.save({ ...input(18, 18, 601), rack: 'A-02-01', boxType: 'PLS', expectedRack: rack, expectedBoxType: box }, userId);
    expect(staging.rows[0]).toMatchObject({ rack: 'A-02-01', boxType: 'PLS' });
    const [pair] = await db.select().from(vendorParts).where(eq(vendorParts.vendorId, vendorId));
    expect(pair).toMatchObject({ rack: 'A-02-01', boxType: 'PLS' });
    await expect(service.save({ ...input(18, 18, 601), rack: 'A-03', expectedRack: rack }, userId)).rejects.toBeInstanceOf(ConflictException);
    expect(staging.rows[0]!.rack).toBe('A-02-01');
    for (const extra of [{ rack: '1234567890123456' }, { boxType: '12345' }]) await expect(service.save({ ...input(18, 18, 601), ...extra }, userId)).rejects.toBeInstanceOf(UnprocessableEntityException);
    const result = await service.list('', 1, material);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).toMatchObject({ material, rack: 'A-02-01', boxType: 'PLS' });
  });

  it('preview mengikuti rak dan kemasan draft tanpa menulis staging', async () => {
    const render = vi.spyOn(previewRenderer, 'renderKanbanPreview').mockResolvedValue(Buffer.from('%PDF-preview'));
    const before = structuredClone(staging.rows);
    await service.preview({ ...input(20, 18, 601), rack: 'DRAFT', boxType: 'BX2' });
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ rack: 'DRAFT', boxType: 'BX2' }), 20, 'BN4', null);
    expect(staging.rows).toEqual(before);
    render.mockRestore();
  });
});
