import { userActor, plantScope } from '../auth/plant-scope';
import { BadRequestException, Body, Put, Controller, Get, Param, Req, StreamableFile } from '@nestjs/common';
import type { Request } from 'express';
import { createReadStream } from 'node:fs';
import { RequirePermission } from '../auth/permissions.guard';
import { PicklistService } from '../picklist/picklist.service';
import { ReceivingService } from '../receiving/receiving.service';
import { DocumentService } from './document.service';
import type { DocKind } from './document.types';

/** Batas data pemanggil; hanya dari token, tidak pernah dari URL. */
function scopeOf(req: Request): number | null {
  const p = req.principal;
  if (p?.kind !== 'user') throw new BadRequestException('Aksi ini hanya untuk akun user');
  return p.vendorId ?? null;
}

function plantOf(req: Request): number | undefined {
  return plantScope(userActor(req));
}

/**
 * Unduh PDF picklist dan kanban (F-26).
 *
 * Berkasnya dibaca dari disk apa adanya — tidak ada render di dalam request
 * (F-27, aturan repo 2). Kalau worker belum selesai, endpoint membalas 404
 * dengan pesan yang bisa ditampilkan layar, bukan menggantung menunggu.
 */
@Controller('picklists')
export class DocumentController {
  constructor(
    private readonly documents: DocumentService,
    private readonly picklists: PicklistService,
  ) {}

  @Put('settings/kanban-print')
  @RequirePermission('setting.write')
  setPrintTiming(@Body('value') value: unknown, @Req() req: Request) {
    if (value !== 'ON_ISSUE' && value !== 'AFTER_CONFIRMATION') throw new BadRequestException('Waktu cetak tidak valid');
    return this.documents.setPrintTiming(value, userActor(req).userId);
  }

  @Get(':id/pdf')
  @RequirePermission('picklist.read')
  picklist(@Param('id') reference: string, @Req() req: Request): Promise<StreamableFile> {
    return this.stream(reference, 'picklist', req);
  }

  @Get(':id/kanban.pdf')
  @RequirePermission('picklist.read')
  kanban(@Param('id') reference: string, @Req() req: Request): Promise<StreamableFile> {
    return this.stream(reference, 'kanban', req);
  }

  /** F-30: Delivery Sheet, ada setelah supplier mengonfirmasi kirim. */
  @Get(':id/delivery-sheet.pdf')
  @RequirePermission('picklist.read')
  deliverySheet(@Param('id') reference: string, @Req() req: Request): Promise<StreamableFile> {
    return this.stream(reference, 'delivery', req);
  }

  @Get(':id/order-sheet.csv')
  @RequirePermission('picklist.read')
  csv(@Param('id') reference: string, @Req() req: Request): Promise<StreamableFile> {
    return this.stream(reference, 'csv', req);
  }

  /** F-26: ketiga dokumen sekaligus, supaya supplier cukup sekali unduh. */
  @Get(':id/dokumen.zip')
  @RequirePermission('picklist.read')
  async bundle(@Param('id') reference: string, @Req() req: Request): Promise<StreamableFile> {
    const scope = scopeOf(req);
    const plantId = plantOf(req);
    const id = await this.picklists.resolveId(reference, scope, plantId);
    const { data, fileName } = await this.documents.bundle(id, scope, plantId);
    if (scope !== null) await this.picklists.markDownloaded(id, scope, plantId, req.principal!.sub);
    return new StreamableFile(data, {
      type: 'application/zip',
      disposition: `attachment; filename="${fileName}"`,
    });
  }

  private async stream(reference: string, kind: DocKind, req: Request): Promise<StreamableFile> {
    const scope = scopeOf(req);
    const plantId = plantOf(req);
    const id = await this.picklists.resolveId(reference, scope, plantId);
    const { path, fileName } = await this.documents.fileFor(id, kind, scope, plantId);

    /*
     * F-29: unduhan pertama SUPPLIER yang menandai DOWNLOADED, bukan unduhan
     * PPIC. PPIC memang rutin membuka PDF untuk mengecek isinya, dan kalau itu
     * ikut menandai, kolom "belum diunduh supplier" di dashboard portal
     * langsung kosong padahal suppliernya belum melihat apa pun.
     */
    if (scope !== null) await this.picklists.markDownloaded(id, scope, plantId, req.principal!.sub);

    return new StreamableFile(createReadStream(path), {
      type: kind === 'csv' ? 'text/csv; charset=utf-16le' : 'application/pdf',
      disposition: `attachment; filename="${fileName}"`,
    });
  }
}

/** Receipt Sheet yang dicetak PPIC setelah sesi scan ditutup (6.5). */
@Controller('receipts')
export class ReceiptDocumentController {
  constructor(
    private readonly documents: DocumentService,
    private readonly receiving: ReceivingService,
  ) {}

  @Get(':id/receipt-sheet.pdf')
  @RequirePermission('receipt.read')
  async receiptSheet(@Param('id') reference: string, @Req() req: Request): Promise<StreamableFile> {
    const plantId = plantOf(req);
    const id = await this.receiving.resolveId(reference, plantId);
    const { path, fileName } = await this.documents.receiptSheetFile(id, plantId);
    return new StreamableFile(createReadStream(path), {
      type: 'application/pdf',
      disposition: `attachment; filename="${fileName}"`,
    });
  }
}
