import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import type { Database } from '@ares/db';
import { InjectDb } from '../db/db.module';
import { watchWorker } from '../system-log/system-log';
import { QueueService } from '../queue/queue.service';
import { RedisService } from '../queue/redis.service';
import { JOBS, QUEUES } from '../queue/queue.constants';
import { MesSyncService } from './mes-sync.service';

@Injectable()
export class MesWorker implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;

  constructor(
    private readonly redis: RedisService,
    private readonly queue: QueueService,
    private readonly mes: MesSyncService,
    @InjectDb() private readonly db: Database,
  ) {}

  async onModuleInit(): Promise<void> {
    this.worker = new Worker(QUEUES.MES, async (job: Job) => {
      if (job.name === JOBS.MES_SYNC) return this.mes.sync();
      return undefined;
    }, { connection: this.redis.client, concurrency: 1 });
    watchWorker(this.worker, this.db);

    const enabled = this.mes.isEnabled();
    if (enabled) {
      await this.queue.addRepeatingEvery(
        QUEUES.MES,
        JOBS.MES_SYNC,
        {},
        Number(process.env.MES_SYNC_INTERVAL_SEC ?? 120) * 1000,
      );
    } else {
      await this.queue.get(QUEUES.MES).removeJobScheduler(`repeat:${JOBS.MES_SYNC}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
  }
}
