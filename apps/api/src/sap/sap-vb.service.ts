import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Database } from '@ares/db';
import type { SapVbDoc, SapVbJob, SapVbPending, SapVbResult, SapVbStatus } from '@ares/contracts';
import { writeAudit } from '../common/audit';
import { InjectDb } from '../db/db.module';
import { JOBS, QUEUES } from '../queue/queue.constants';
import { QueueService } from '../queue/queue.service';
import { StagingDbService } from './staging-db.service';

const VB_TIMEOUT_MS = 120_000;

/** Syaratnya harus sama dengan `PendingARES` di program VB, supaya daftar di layar = yang bisa diproses. */
const PENDING_SQL = `
SELECT RTRIM(H.CHR_PDS_NO) AS pds, H.INT_PDS_PROCSEQ AS seq, MAX(RTRIM(H.CHR_SUPPLIER_NAME)) AS supplier,
  COUNT(*) AS parts, SUM(L.INT_RECQTY) AS qty
FROM dbo.TT_PURCHASE_RECEIPT_H H
INNER JOIN dbo.TT_PURCHASE_RECEIPT_L L ON L.CHR_PDS_NO = H.CHR_PDS_NO AND L.INT_PDS_PROCSEQ = H.INT_PDS_PROCSEQ
WHERE H.CHR_NUB_PC = 'ARES' AND H.CHR_REMARKS LIKE 'ARES-GR:%' AND H.CHR_UPLOAD = '0'
  AND ISNULL(RTRIM(H.CHR_FLG_DEL), '') IN ('', '0') AND ISNULL(RTRIM(H.CHR_FLG_INS_R3), '') IN ('', '0')
  AND ISNULL(RTRIM(H.CHR_RPTNO_R3), '') = '' AND ISNULL(RTRIM(H.CHR_ERROR_FLAG_R3), '') = ''
GROUP BY H.CHR_PDS_NO, H.INT_PDS_PROCSEQ
ORDER BY H.CHR_PDS_NO, H.INT_PDS_PROCSEQ`;

export interface VbOutput { code: number | null; stdout: string; timedOut: boolean }

/**
 * VB memanggil SAP sekali per part dan baru mendapat nomor di panggilan
 * terakhir. Selesai tanpa nomor bukan berhasil, walaupun exit code-nya 0.
 */
export function readVbOutput({ code, stdout, timedOut }: VbOutput): Omit<SapVbResult, 'pds'> {
  if (timedOut) return { sapDocNumber: null, error: 'SAP belum menjawab dalam 2 menit. Cek dulu di SAP sebelum mengirim ulang.' };
  const doc = [...stdout.matchAll(/^MATERIALDOCUMENT:[ \t]*(\d*)/gm)].at(-1)?.[1];
  if (code === 0 && doc) return { sapDocNumber: doc, error: null };
  const last = stdout.trim().split(/\r?\n/).at(-1)?.slice(0, 300);
  return { sapDocNumber: null, error: code === 0
    ? 'SAP tidak memberi nomor dokumen. Cek dulu di SAP sebelum mengirim ulang.'
    : last || 'Program VB tidak bisa dijalankan. Periksa SAP_VB_EXE.' };
}

/**
 * ponytail: tombol sementara untuk menjalankan VB_AIIA_RECEIPT.exe. Hanya hidup
 * bila SAP_VB_EXE diisi, dan API-nya harus di Windows (server ares-dev Linux).
 * Hapus file ini, controller, dan kartunya setelah SAP mengambil GR sendiri.
 */
@Injectable()
export class SapVbService {
  constructor(private readonly staging: StagingDbService, private readonly queue: QueueService,
    @InjectDb() private readonly db: Database) {}

  private get exe(): string { return process.env.SAP_VB_EXE?.trim() ?? ''; }

  async status(): Promise<SapVbStatus> {
    if (!this.exe) return { enabled: false, pending: [], error: null };
    try {
      return { enabled: true, pending: await this.pending(), error: null };
    } catch {
      return { enabled: true, pending: [], error: 'Data staging belum bisa dibaca. Periksa jaringan.' };
    }
  }

  async pending(): Promise<SapVbPending[]> {
    const pool = await this.staging.connect();
    return (await pool.request().query<SapVbPending>(PENDING_SQL)).recordset;
  }

  async enqueue(docs: SapVbDoc[], userId: number) {
    if (!this.exe) throw new ConflictException('Program VB belum dipasang di server ini.');
    // Sekali saja: percobaan ulang otomatis bisa membuat GR dobel di SAP.
    return { jobId: await this.queue.add(QUEUES.SAP, JOBS.SAP_RUN_VB, { docs, userId }, { attempts: 1 }) };
  }

  async job(id: string): Promise<SapVbJob> {
    const job = await this.queue.get(QUEUES.SAP).getJob(id);
    if (!job || job.name !== JOBS.SAP_RUN_VB) throw new NotFoundException('Proses kirim tidak ditemukan');
    return { state: await job.getState(), result: (job.returnvalue as SapVbResult[] | null) ?? null, error: job.failedReason || null };
  }

  /** Hanya dokumen yang dilihat pengguna saat menekan tombol DAN masih menunggu. */
  async run(docs: SapVbDoc[], userId: number): Promise<SapVbResult[]> {
    const waiting = await this.pending();
    const results: SapVbResult[] = [];
    for (const doc of docs) {
      const row = waiting.find((item) => item.pds === doc.pds && item.seq === doc.seq);
      if (!row) {
        results.push({ pds: doc.pds, sapDocNumber: null, error: 'Tidak dikirim, sudah tidak ada di daftar tunggu.' });
        continue;
      }
      const result = { pds: row.pds, ...readVbOutput(await this.exec(row.pds, row.seq)) };
      results.push(result);
      await this.db.transaction((tx) => writeAudit(tx, 'SAP_VB', row.pds, 'RUN_VB', userId, null, { ...row, ...result }));
      // Biasanya koneksi atau SAP-nya yang bermasalah; sisanya jangan dipaksa.
      if (result.error) break;
    }
    return results;
  }

  exec(pds: string, seq: number): Promise<VbOutput> {
    return new Promise((resolve) => {
      execFile(this.exe, [pds, String(seq)], { cwd: dirname(this.exe), timeout: VB_TIMEOUT_MS, windowsHide: true },
        (error, stdout) => resolve({
          code: error ? (typeof error.code === 'number' ? error.code : null) : 0, stdout, timedOut: Boolean(error?.killed),
        }));
    });
  }
}
