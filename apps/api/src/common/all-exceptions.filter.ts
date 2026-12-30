import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Database } from '@ares/db';
import type { Request, Response } from 'express';
import { recordSystemLog } from '../system-log/system-log';

/** Penolakan aturan bisnis; salah isi form (400) dan salah login (401) bukan bahan log. */
const DITOLAK: number[] = [HttpStatus.CONFLICT, HttpStatus.UNPROCESSABLE_ENTITY];

/** Menyeragamkan bentuk error yang keluar dari API dan mencatatnya ke Log Sistem. */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  constructor(private readonly db: Database) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const status = exception instanceof HttpException ? exception.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;

    if (status >= 500 || DITOLAK.includes(status)) {
      void recordSystemLog(this.db, {
        level: status >= 500 ? 'ERROR' : 'WARN',
        source: 'api',
        // Pola route, bukan alamat lengkap: ID dan isi query tidak ikut tersimpan.
        path: `${req.method} ${(req.route as { path?: string } | undefined)?.path ?? 'alamat tidak dikenal'}`,
        userId: req.principal?.kind === 'user' ? req.principal.sub : null,
        error: exception,
        // Alasan penolakan sudah lengkap di pesannya; jejak kode hanya berguna untuk error.
        ...(status >= 500 ? {} : { detail: null }),
      });
    }

    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      if (status === HttpStatus.TOO_MANY_REQUESTS && typeof body === 'object' &&
          'retryAfterSeconds' in body && typeof body.retryAfterSeconds === 'number' &&
          Number.isInteger(body.retryAfterSeconds) && body.retryAfterSeconds > 0) {
        res.setHeader('Retry-After', String(body.retryAfterSeconds));
      }
      res.status(status).json(
        typeof body === 'object'
          ? body
          : { statusCode: status, error: exception.name, message: String(body) },
      );
      return;
    }

    // Error tak terduga: rinciannya hanya di log, jangan bocorkan ke client.
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: 500,
      error: 'InternalServerError',
      message: 'Terjadi kesalahan, coba lagi',
    });
  }
}
