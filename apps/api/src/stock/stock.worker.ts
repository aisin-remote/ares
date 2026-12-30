import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import type { Database } from '@ares/db';
import { InjectDb } from '../db/db.module';
import { purgeSystemLogs, watchWorker } from '../system-log/system-log';
import { QueueService } from '../queue/queue.service';
import { RedisService } from '../queue/redis.service';
import { JOBS, QUEUES } from '../queue/queue.constants';
import { StockSnapshotService } from './stock-snapshot.service';

/**
 * Pembeku saldo stok harian (F-41).
 *
 * Dijadwalkan lewat cron 00:20 jam pabrik — setelah tengah malam, supaya
 * mutasi kemarin sudah lengkap, tetapi sebelum shift pagi membuka layar Stok
 * WH. Jadwalnya idempoten (`upsertJobScheduler`), jadi restart tidak membuat
 * jadwal kedua, dan job-nya sendiri boleh jalan berapa kali pun.
 */
@Injectable()
export class StockWorker implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;

  constructor(
    private readonly redis: RedisService,
    private readonly queue: QueueService,
    private readonly snapshot: StockSnapshotService,
    @InjectDb() private readonly db: Database,
  ) {}

  async onModuleInit(): Promise<void> {
    this.worker = new Worker(
      QUEUES.STOCK,
      async (job: Job) => {
        if (job.name === JOBS.SNAPSHOT_STOCK) return this.snapshot.run();
        // Menumpang antrean harian ini: satu perintah hapus tidak perlu worker sendiri.
        if (job.name === JOBS.CLEAN_SYSTEM_LOG) return purgeSystemLogs(this.db);
        return undefined;
      },
      { connection: this.redis.client, concurrency: 1 },
    );
    watchWorker(this.worker, this.db);

    await this.queue.addRepeating(
      QUEUES.STOCK,
      JOBS.SNAPSHOT_STOCK,
      {},
      process.env.STOCK_SNAPSHOT_CRON ?? '20 0 * * *',
    );
    await this.queue.addRepeating(QUEUES.STOCK, JOBS.CLEAN_SYSTEM_LOG, {}, '40 0 * * *');
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
