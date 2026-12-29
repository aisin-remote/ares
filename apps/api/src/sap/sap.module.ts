import { Module } from '@nestjs/common';
import { QueueModule } from '../queue/queue.module';
import { SapOutboxService } from './sap-outbox.service';
import { SapWriterService } from './sap-writer.service';
import { SapController } from './sap.controller';
import { SapWorker } from './sap.worker';
import { FakeSapGateway, MssqlStagingGateway, SAP_GATEWAY } from './sap.gateway';
import { StagingDbService } from './staging-db.service';
import { SapPoGateway } from './sap-po.gateway';
import { SapPoService } from './sap-po.service';
import { SapMasterGateway } from './sap-master.gateway';
import { SapMasterService } from './sap-master.service';
import { SapKanbanService } from './sap-kanban.service';
import { StagingMasterService } from './staging-master.service';
import { SapVbController } from './sap-vb.controller';
import { SapVbService } from './sap-vb.service';

@Module({
  imports: [QueueModule],
  controllers: [SapVbController, SapController],
  providers: [
    StagingDbService,
    SapPoGateway,
    SapPoService,
    SapMasterGateway,
    SapMasterService,
    SapKanbanService,
    StagingMasterService,
    SapOutboxService,
    SapWriterService,
    SapVbService,
    SapWorker,
    {
      provide: SAP_GATEWAY,
      inject: [StagingDbService],
      useFactory: (staging: StagingDbService) =>
        process.env.SAP_GATEWAY === 'mssql'
          ? new MssqlStagingGateway(staging)
          : new FakeSapGateway(),
    },
  ],
  exports: [SapOutboxService, SapPoService, StagingDbService, StagingMasterService],
})
export class SapModule {}
