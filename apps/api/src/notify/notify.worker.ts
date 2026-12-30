import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import type { Database } from '@ares/db';
import { InjectDb } from '../db/db.module';
import { watchWorker } from '../system-log/system-log';
import { RedisService } from '../queue/redis.service';
import { QueueService } from '../queue/queue.service';
import { QUEUES, JOBS } from '../queue/queue.constants';
import {
  NotifyService,
  type LoginOtpEmailJob,
  type NotificationJob,
  type VendorPartNoticeJob,
} from './notify.service';

/** Worker `send-notification` (F-31): SMTP lambat/mati tidak boleh menahan request. */
@Injectable()
export class NotifyWorker implements OnModuleInit, OnModuleDestroy {
  private worker?: Worker;

  constructor(
    private readonly redis: RedisService,
    private readonly queue: QueueService,
    private readonly notify: NotifyService,
    @InjectDb() private readonly db: Database,
  ) {}

  async onModuleInit(): Promise<void> {
    this.worker = new Worker(
      QUEUES.NOTIFICATION,
      async (job: Job<NotificationJob | VendorPartNoticeJob | LoginOtpEmailJob>) => {
        if (job.name === JOBS.SEND_NOTIFICATION)
          return this.notify.sendPicklistNotice(job.data as NotificationJob,
            job.attemptsMade + 1 < (job.opts.attempts ?? 1));
        if (job.name === JOBS.NOTIFY_VENDOR_PART)
          return this.notify.sendVendorPartNotice(job.data as VendorPartNoticeJob);
        if (job.name === JOBS.SEND_LOGIN_OTP)
          return this.notify.sendLoginOtp(job.data as LoginOtpEmailJob);
        if (job.name === JOBS.SEND_REMINDER) return this.notify.sendDueReminders();
        return undefined;
      },
      { connection: this.redis.client, concurrency: 2 },
    );
    watchWorker(this.worker, this.db);
    await this.queue.addRepeating(QUEUES.NOTIFICATION, JOBS.SEND_REMINDER, {}, '*/15 * * * *');
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close().catch(() => undefined);
  }
}
