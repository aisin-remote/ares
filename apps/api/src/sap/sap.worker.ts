import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import type { Database } from '@ares/db';
import { InjectDb } from '../db/db.module';
import { watchWorker } from '../system-log/system-log';
import { RedisService } from '../queue/redis.service';
import { QueueService } from '../queue/queue.service';
import { QUEUES, JOBS } from '../queue/queue.constants';
import { SapOutboxService } from './sap-outbox.service';
import { SapWriterService } from './sap-writer.service';
import { SapPoService } from './sap-po.service';
import { SapMasterService } from './sap-master.service';
import { SapVbService } from './sap-vb.service';
import { readStagingConfig } from './staging.config';

/** Sesering apa perpindahan barang dikumpulkan dan dikirim. */
const POLA_CRON = '* * * * *';

/**
 * Menjalankan pengumpulan dan pengiriman dokumen SAP secara berkala.
 *
 * Dua langkah dipisah dengan sengaja. Pengumpulan hanya menyentuh MySQL dan
 * selalu bisa jalan; pengiriman bergantung pada MS SQL yang bisa saja mati.
 * Menyatukannya berarti gangguan jaringan ke MS SQL ikut menghentikan
 * pencatatan dokumen — dan tunggakannya jadi tidak terlihat di mana pun.
 */
@Injectable()
export class SapWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SapWorker.name);
  private worker?: Worker;

  constructor(
    private readonly redis: RedisService,
    private readonly queue: QueueService,
    private readonly outbox: SapOutboxService,
    private readonly writer: SapWriterService,
    private readonly po: SapPoService,
    private readonly master: SapMasterService,
    private readonly vb: SapVbService,
    @InjectDb() private readonly db: Database,
  ) {}

  async onModuleInit(): Promise<void> {
    this.worker = new Worker(
      QUEUES.SAP,
      async (job: Job) => {
        if (job.name === JOBS.SAP_SYNC_MASTER) return this.master.sync(job.data?.preview === true, Number(job.data?.userId));
        if (job.name === JOBS.SAP_RUN_VB) return this.vb.run(job.data.docs, Number(job.data.userId));
        if (job.name === JOBS.SAP_SYNC_PO) {
          // Jadwal harian tidak membawa bulan: service memutuskan apakah hari ini tanggal tarik.
          return job.data?.month ? this.po.sync(job.data.month, job.data.preview === true) : this.po.runScheduled();
        }
        if (job.name === JOBS.COLLECT_SAP_OUTBOX) {
          const receiptId = Number.isSafeInteger(job.data?.receiptId) && job.data.receiptId > 0 ? Number(job.data.receiptId) : undefined;
          const hasil = await this.outbox.collect(undefined, receiptId);
          // Dokumen yang tertahan dicoba lepas tiap putaran: begitu movement
          // type-nya diisi, tunggakannya jalan sendiri tanpa perlu disentuh.
          await this.outbox.releaseHeld();
          if (receiptId) await this.writer.flush();
          return hasil;
        }
        if (job.name === JOBS.FLUSH_SAP_OUTBOX) {
          const ids = Array.isArray(job.data?.ids)
            ? job.data.ids.filter((id: unknown): id is number => Number.isInteger(id))
            : undefined;
          const plantId = Number.isInteger(job.data?.plantId) ? Number(job.data.plantId) : undefined;
          const hasil = await this.writer.flush(ids, plantId);
          // Putaran terjadwal sekalian membaca hasil posting SAP untuk GR di staging (F-45).
          const gr = !ids && !plantId ? await this.writer.syncGrResults() : undefined;
          // Dokumen gagal tidak menggagalkan job; jumlahnya dibawa ke Log Sistem.
          return { ...hasil, gr, belumMasuk: await this.outbox.unsent() };
        }
        return undefined;
      },
      { connection: this.redis.client, concurrency: 1 },
    );

    watchWorker(this.worker, this.db);

    // upsertJobScheduler bersifat idempoten: restart tidak menghasilkan
    // jadwal kedua yang berjalan paralel.
    for (const name of [JOBS.COLLECT_SAP_OUTBOX, JOBS.FLUSH_SAP_OUTBOX]) {
      await this.queue.addRepeating(QUEUES.SAP, name, {}, POLA_CRON);
    }
    if (readStagingConfig().STAGING_PULL_ENABLED) {
      // F-44: dicek tiap hari 00.30 WIB; tanggal tarik dibaca dari TM_SETTING saat job jalan,
      // jadi perubahan tanggal oleh admin tidak perlu menjadwal ulang.
      await this.queue.addRepeating(QUEUES.SAP, JOBS.SAP_SYNC_PO, {}, '30 0 * * *');
    } else {
      await this.queue.get(QUEUES.SAP).removeJobScheduler(`repeat:${JOBS.SAP_SYNC_PO}`);
    }

    this.logger.log(
      'pengumpul outbox SAP berjalan tiap menit' +
        (this.writer.aktif ? '' : ' — pengiriman ke MS SQL belum dinyalakan'),
    );
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
