import { userActor, plantScope } from '../auth/plant-scope';
import {
  BadRequestException,
  ForbiddenException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  openReceiptSchema,
  scanReceiptSchema,
  closeReceiptSchema,
  cancelReceiptSchema,
  receiveClaimSchema,
  manualReceiptSchema,
  type ManualReceiptInput,
  type OpenReceiptInput,
  type ScanReceiptInput,
  type CloseReceiptInput,
  type CancelReceiptInput,
  type ReceiveClaimInput,
} from '@ares/contracts';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { RequirePermission } from '../auth/permissions.guard';
import { ReceivingService } from './receiving.service';

/** Sesi scan dijalankan operator gudang yang login (keyboard-wedge di browser, PRD §9). */
const actorOf = userActor;

function scanOperator(req: Request) {
  const actor = actorOf(req);
  if (actor.role !== 'warehouse') throw new ForbiddenException('Gunakan akun Receiving untuk membuka sesi dan scan.');
  return actor;
}

@Controller('receipts')
export class ReceivingController {
  constructor(private readonly receiving: ReceivingService) {}

  @Post(':id/manual')
  @RequirePermission('receipt.manual')
  async manual(
    @Param('id') reference: string,
    @Body(new ZodValidationPipe(manualReceiptSchema)) body: ManualReceiptInput,
    @Req() req: Request,
  ) {
    const actor = actorOf(req);
    return this.receiving.saveManual(
      await this.receiving.resolveId(reference, plantScope(actor)), body, actor,
    );
  }

  /** F-34: scan barcode picklist → sesi OPEN (atau lanjutkan yang ada). */
  @Post('open')
  @RequirePermission('receipt.open')
  open(
    @Body(new ZodValidationPipe(openReceiptSchema)) body: OpenReceiptInput,
    @Req() req: Request,
  ) {
    return this.receiving.open(body.code, scanOperator(req));
  }

  /** F-35: progres per line. */
  @Get(':id')
  @RequirePermission('receipt.read')
  async get(@Param('id') reference: string, @Req() req: Request) {
    const actor = actorOf(req);
    return this.receiving.get(await this.receiving.resolveId(reference, plantScope(actor)), plantScope(actor));
  }

  /** F-36/F-38: satu scan kanban; `clientRef` dikembalikan apa adanya. */
  @Post(':id/scan')
  @RequirePermission('receipt.scan')
  async scan(
    @Param('id') reference: string,
    @Body(new ZodValidationPipe(scanReceiptSchema)) body: ScanReceiptInput,
    @Req() req: Request,
  ) {
    const actor = scanOperator(req);
    const out = await this.receiving.scan(
      await this.receiving.resolveId(reference, plantScope(actor)), body.code, actor,
    );
    return { ...out, clientRef: body.clientRef ?? null };
  }

  /** F-37: tutup sesi; alasan wajib bila ada yang kurang (6.5.2). */
  @Post(':id/close')
  @RequirePermission('receipt.close')
  async close(
    @Param('id') reference: string,
    @Body(new ZodValidationPipe(closeReceiptSchema)) body: CloseReceiptInput,
    @Req() req: Request,
  ) {
    const actor = actorOf(req);
    return this.receiving.close(
      await this.receiving.resolveId(reference, plantScope(actor)), body.reason, actor,
    );
  }

  @Post(':id/confirm')
  @RequirePermission('receipt.close')
  async confirm(@Param('id') reference: string, @Req() req: Request) {
    const actor = actorOf(req);
    return this.receiving.confirm(await this.receiving.resolveId(reference, plantScope(actor)), actor);
  }

  /** F-25: recovery yang gagal terbit saat penutupan diterbitkan PPIC setelah PO-nya ada. */
  @Post(':id/recovery')
  @RequirePermission('picklist.issue')
  async issueRecovery(@Param('id') reference: string, @Req() req: Request) {
    const actor = actorOf(req);
    return this.receiving.issueRecovery(await this.receiving.resolveId(reference, plantScope(actor)), actor);
  }

  /**
   * Terima barang claim tanpa scan. `id` di sini adalah Order Sheet claim,
   * bukan sesi scan: claim tidak punya kanban dan tidak diangkat ke SAP.
   */
  @Post('claim/:picklistId')
  @RequirePermission('receipt.close')
  async receiveClaim(
    @Param('picklistId') picklistId: string,
    @Body(new ZodValidationPipe(receiveClaimSchema)) body: ReceiveClaimInput,
    @Req() req: Request,
  ) {
    const actor = actorOf(req);
    return this.receiving.receiveClaim(Number(picklistId), body, actor);
  }

  /** F-40: PPIC membatalkan receipt sebelum GR terkirim; GR yang sudah POSTED menghasilkan reversal 102. */
  @Post(':id/cancel')
  @RequirePermission('receipt.cancel')
  async cancel(
    @Param('id') reference: string,
    @Body(new ZodValidationPipe(cancelReceiptSchema)) body: CancelReceiptInput,
    @Req() req: Request,
  ) {
    const actor = actorOf(req);
    return this.receiving.cancel(
      await this.receiving.resolveId(reference, plantScope(actor)), body.reason, actor,
    );
  }
}
