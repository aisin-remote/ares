import { BadRequestException, ForbiddenException, Body, Controller, Get, Post, Put, Patch, Param, Query, Req, Header, StreamableFile } from '@nestjs/common';
import { isStagingMasterEntity, poScheduleSchema, saveSapKanbanSchema, type PoScheduleInput, type SaveSapKanbanInput } from '@ares/contracts';
import { userActor, plantScope } from '../auth/plant-scope';
import type { Request } from 'express';
import { searchText } from '@ares/domain';
import { z } from 'zod';
import { SapOutboxService } from './sap-outbox.service';
import { SapWriterService } from './sap-writer.service';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RequirePermission } from '../auth/permissions.guard';
import { QueueService } from '../queue/queue.service';
import { JOBS, QUEUES } from '../queue/queue.constants';
import { SapPoService } from './sap-po.service';
import { SapMasterService } from './sap-master.service';
import { SapKanbanService } from './sap-kanban.service';
import { LimitRequests } from '../auth/rate-limit.guard';
import { StagingMasterService } from './staging-master.service';

function actorOf(req: Request): { userId: number; plantId: number } {
  if (req.principal?.kind !== 'user') throw new BadRequestException('Aksi ini hanya untuk user');
  if (req.principal.plantId == null) throw new BadRequestException('Akun Anda belum terhubung ke pabrik');
  return { userId: req.principal.sub, plantId: req.principal.plantId };
}

export function outboxActorOf(req: Request): { userId: number; plantId?: number } {
  if (req.principal?.kind !== 'user' || req.principal.role !== 'admin')
    throw new ForbiddenException('Status Pengiriman SAP hanya untuk Admin');
  return { userId: req.principal.sub };
}

const retrySchema = z.object({
  ids: z.array(z.coerce.number().int().positive()).min(1, 'Pilih minimal satu dokumen'),
});
type RetryInput = z.infer<typeof retrySchema>;

const statusSchema = z.enum([
  'ALL', 'PENDING', 'PROCESSING', 'STAGED', 'POSTED', 'FAILED', 'HELD', 'SKIPPED',
]);
const docTypeSchema = z.enum(['ALL', 'ORDER', 'ORDER_CANCEL', 'GR', 'GR_REVERSAL']);
const poMonthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Bulan harus YYYY-MM');
const poSyncSchema = z.object({ month: poMonthSchema, preview: z.boolean().default(false) });
const masterSyncSchema = z.object({ preview: z.boolean().default(false) });
const kanbanDetailSchema = saveSapKanbanSchema.pick({ supplierId: true, material: true }).extend({
  kanbanId: z.preprocess((value) => value === undefined ? null : value, z.coerce.number().int().positive().nullable()),
});

function filter<T extends z.ZodTypeAny>(schema: T, value: string | undefined, label: string) {
  if (!value) return undefined;
  const result = schema.safeParse(value);
  if (!result.success) throw new BadRequestException(`${label} tidak valid`);
  return result.data as z.infer<T>;
}

function day(value: string | undefined, end = false): Date | undefined {
  if (!value) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new BadRequestException('Format tanggal tidak valid');
  const [year, month, date] = value.split('-').map(Number);
  if (month! < 1 || month! > 12 || date! < 1 || date! > new Date(Date.UTC(year!, month!, 0)).getUTCDate())
    throw new BadRequestException('Tanggal tidak valid');
  const result = new Date(`${value}T00:00:00+07:00`);
  if (end) result.setUTCDate(result.getUTCDate() + 1);
  return result;
}

@Controller('sap')
export class SapController {
  constructor(
    private readonly outbox: SapOutboxService,
    private readonly writer: SapWriterService,
    private readonly queue: QueueService,
    private readonly po: SapPoService,
    private readonly master: SapMasterService,
    private readonly kanban: SapKanbanService,
    private readonly stagingMaster: StagingMasterService,
  ) {}

  @Get('master/suppliers')
  @RequirePermission('master.read')
  supplierReferences() { return this.stagingMaster.supplierReferences(); }

  @Get('reports/suppliers')
  @RequirePermission('report.arrival.read')
  reportSuppliers() { return this.stagingMaster.supplierReferences(); }

  @Get('master/order-packaging')
  @RequirePermission('queue.write')
  orderPackaging(@Req() req: Request, @Query('vendorId') vendorId?: string) {
    if (vendorId !== undefined && !/^[1-9]\d*$/.test(vendorId)) throw new BadRequestException('Supplier tidak valid');
    return this.stagingMaster.queuePackaging(plantScope(userActor(req)), vendorId ? Number(vendorId) : undefined);
  }

  @Get('master/standards')
  @RequirePermission('master.read')
  standardOptions() { return this.stagingMaster.standardOptions(); }

  @Get('master/standards/rows')
  @RequirePermission('master.read')
  listStandards(@Query('q') q?: string, @Query('page') page?: string) {
    return this.stagingMaster.listStandards(q?.slice(0, 100), filter(z.coerce.number().int().min(1).max(1_000_000), page, 'Halaman') ?? 1);
  }

  @Put('master/standards')
  @RequirePermission('master.write')
  saveStandards(@Body() body: unknown, @Req() req: Request) {
    if (req.principal?.kind !== 'user' || !req.principal.role) throw new BadRequestException('Akun pengguna diperlukan.');
    return this.stagingMaster.saveStandards(body, { userId: req.principal.sub, role: req.principal.role });
  }

  @Post('master/cutoffs')
  @RequirePermission('setting.write')
  createCutoff(@Body() body: Record<string, unknown>, @Req() req: Request) {
    if (req.principal?.kind !== 'user' || !req.principal.role) throw new BadRequestException('Akun pengguna diperlukan.');
    return this.stagingMaster.saveCutoff(null, body, { userId: req.principal.sub, role: req.principal.role });
  }

  @Get('master/cutoffs')
  @RequirePermission('setting.write')
  listCutoffs(@Query('q') q?: string, @Query('page') page?: string) {
    return this.stagingMaster.listCutoffs(q?.slice(0, 100), filter(z.coerce.number().int().min(1).max(1_000_000), page, 'Halaman') ?? 1);
  }

  @Patch('master/cutoffs/:id')
  @RequirePermission('setting.write')
  updateCutoff(@Param('id') id: string, @Body() body: Record<string, unknown>, @Req() req: Request) {
    if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) < 1) throw new BadRequestException('ID jadwal tidak valid.');
    if (req.principal?.kind !== 'user' || !req.principal.role) throw new BadRequestException('Akun pengguna diperlukan.');
    return this.stagingMaster.saveCutoff(Number(id), body, { userId: req.principal.sub, role: req.principal.role });
  }

  @Get('master/live/:entity')
  @RequirePermission('master.read')
  liveMaster(@Param('entity') entity: string, @Query('q') q?: string, @Query('page') page?: string, @Query('perPage') perPage?: string) {
    if (!isStagingMasterEntity(entity)) throw new BadRequestException('Entitas staging tidak dikenal.');
    const currentPage = filter(z.coerce.number().int().min(1).max(1_000_000), page, 'Halaman') ?? 1;
    const size = filter(z.coerce.number().int().min(1).max(200), perPage, 'Jumlah baris') ?? 25;
    return this.stagingMaster.list(entity, q?.slice(0, 100), currentPage, size);
  }

  @Patch('master/live/:entity/:key')
  @RequirePermission('master.write')
  updateLiveMaster(@Param('entity') entity: string, @Param('key') key: string, @Body() body: unknown, @Req() req: Request) {
    if (!isStagingMasterEntity(entity) || key.length > 80) throw new BadRequestException('Identitas staging tidak valid.');
    if (req.principal?.kind !== 'user' || !['admin', 'ppic'].includes(req.principal.role ?? '')) throw new BadRequestException('Pengaturan master hanya untuk Admin atau PPIC.');
    return this.stagingMaster.update(entity, key, body, { userId: req.principal.sub, role: req.principal.role! });
  }

  @Get('kanban')
  @RequirePermission('sap.kanban.write')
  listKanban(@Query('q') search?: string, @Query('page') page?: string, @Query('material') material?: string) {
    if (material && material.length > 18) throw new BadRequestException('Nomor material tidak valid.');
    return this.kanban.list(search?.slice(0, 100), Math.max(1, Math.floor(Number(page)) || 1), material || null);
  }

  @Get('kanban/detail')
  @RequirePermission('sap.kanban.write')
  getKanban(@Query(new ZodValidationPipe(kanbanDetailSchema)) query: z.infer<typeof kanbanDetailSchema>) {
    return this.kanban.get(query.supplierId, query.material, query.kanbanId);
  }

  @Post('kanban/preview')
  @RequirePermission('sap.kanban.write')
  @LimitRequests({ limit: 20, windowSeconds: 60 })
  @Header('Cache-Control', 'private, no-store')
  async previewKanban(@Body(new ZodValidationPipe(saveSapKanbanSchema)) body: SaveSapKanbanInput) {
    return new StreamableFile(await this.kanban.preview(body), {
      type: 'application/pdf', disposition: 'inline; filename="kanban-preview.pdf"',
    });
  }

  @Put('kanban')
  @RequirePermission('sap.kanban.write')
  saveKanban(@Body(new ZodValidationPipe(saveSapKanbanSchema)) body: SaveSapKanbanInput, @Req() req: Request) {
    if (req.principal?.kind !== 'user') throw new BadRequestException('Aksi ini hanya untuk user');
    return this.kanban.save(body, req.principal.sub);
  }

  @Get('po/status')
  @RequirePermission('outbox.read')
  poStatus(@Query('month') month?: string) {
    return this.po.status(filter(poMonthSchema, month, 'Bulan'));
  }

  @Get('po/live')
  @RequirePermission('outbox.read')
  livePo(@Query('month') month?: string, @Query('supplier') supplier?: string) {
    if (supplier && supplier.length > 16) throw new BadRequestException('Kode supplier tidak valid.');
    return this.po.liveOverview(filter(poMonthSchema, month, 'Bulan') ?? new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7), supplier);
  }

  @Post('po/sync')
  @RequirePermission('sap.po.sync')
  syncPo(@Body(new ZodValidationPipe(poSyncSchema)) body: z.infer<typeof poSyncSchema>, @Req() req: Request) {
    return this.po.enqueue(body.month, body.preview, actorOf(req).userId);
  }

  /** F-01/F-02: tarik master supplier, part, dan part supplier dari staging SAP. */
  @Post('master/sync')
  @RequirePermission('sap.master.sync')
  syncMaster(@Body(new ZodValidationPipe(masterSyncSchema)) body: z.infer<typeof masterSyncSchema>, @Req() req: Request) {
    return this.master.enqueue(body.preview, actorOf(req).userId);
  }

  @Get('master/jobs/:id')
  @RequirePermission('outbox.read')
  masterJob(@Param('id') id: string) {
    return this.master.job(id);
  }

  /** F-44: tanggal tarik PO bulanan. */
  @Put('po/schedule')
  @RequirePermission('setting.write')
  setPoSchedule(@Body(new ZodValidationPipe(poScheduleSchema)) body: PoScheduleInput, @Req() req: Request) {
    return this.po.setPullDay(body.day, actorOf(req).userId);
  }

  @Get('po/jobs/:id')
  @RequirePermission('outbox.read')
  poJob(@Param('id') id: string) {
    return this.po.job(id);
  }

  /** Ringkasan antrean, untuk kartu di layar pemantauan. */
  @Get('summary')
  @RequirePermission('outbox.read')
  async summary(@Req() req: Request) {
    const { plantId } = outboxActorOf(req);
    return {
      ...(await this.outbox.summary(plantId)),
      pengirimanAktif: this.writer.aktif,
      gateway: this.writer.mode,
    };
  }

  @Get('outbox')
  @RequirePermission('outbox.read')
  list(
    @Req() req: Request,
    @Query('page') page?: string,
    @Query('perPage') perPage?: string,
    @Query('status') status?: string,
    @Query('docType') docType?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('q') q?: string,
  ) {
    return this.outbox.list({
      page: Math.max(1, Number(page) || 1),
      perPage: Math.min(100, Math.max(1, Number(perPage) || 25)),
      status: filter(statusSchema, status, 'Status'),
      docType: filter(docTypeSchema, docType, 'Jenis dokumen'),
      from: day(from),
      toExclusive: day(to, true),
      q: searchText(q),
    }, outboxActorOf(req).plantId);
  }

  /** Mengumpulkan sekarang juga, tanpa menunggu putaran berikutnya. */
  @Post('collect')
  @RequirePermission('outbox.collect')
  async collect(@Req() req: Request) {
    const { plantId } = outboxActorOf(req);
    const hasil = await this.outbox.collect(plantId);
    const lepas = await this.outbox.releaseHeld(plantId);
    await this.queue.add(QUEUES.SAP, JOBS.FLUSH_SAP_OUTBOX, { plantId });
    return { ...hasil, ...lepas, dijadwalkan: true };
  }

  @Post('retry')
  @RequirePermission('outbox.retry')
  async retry(@Body(new ZodValidationPipe(retrySchema)) body: RetryInput, @Req() req: Request) {
    const actor = outboxActorOf(req);
    const hasil = await this.outbox.retry(body.ids, actor.userId, actor.plantId);
    if (hasil.diulang > 0)
      await this.queue.add(QUEUES.SAP, JOBS.FLUSH_SAP_OUTBOX, {
        ids: body.ids,
        plantId: actor.plantId,
      });
    return { ...hasil, dijadwalkan: hasil.diulang > 0 };
  }

  @Post('hold')
  @RequirePermission('outbox.hold')
  hold(@Body(new ZodValidationPipe(retrySchema)) body: RetryInput, @Req() req: Request) {
    const actor = outboxActorOf(req);
    return this.outbox.hold(body.ids, actor.userId, actor.plantId);
  }
}
