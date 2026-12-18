import { StagingDbService } from './staging-db.service';
import { stageSapOrder } from './sap-order.gateway';
import { readSapGrResults, stageSapGr, StagingGrValidationError } from './sap-gr.gateway';
import type { sapOutbox } from '@ares/db';
import type { StagingGrRow } from '@ares/domain';
import { readStagingConfig } from './staging.config';

export const SAP_GATEWAY = Symbol('SAP_GATEWAY');

export type SapGatewayResult =
  | { status: 'STAGED'; sapDocNumber?: never }
  | { status: 'POSTED'; sapDocNumber: string };

export interface SapGateway {
  readonly mode: 'fake' | 'mssql';
  readonly enabled: boolean;
  readonly supportedDocTypes?: readonly string[];
  /** Harus idempoten terhadap row.idempotencyKey. */
  send(row: typeof sapOutbox.$inferSelect): Promise<SapGatewayResult>;
  /** Hasil SAP untuk GR yang STAGED, per nomor receipt. Tidak ada = langsung POSTED saat send. */
  readGrResults?(receiptNos: readonly string[]): Promise<Map<string, StagingGrRow>>;
}

/** Gateway deterministik untuk development dan pilot tanpa SAP. */
export class FakeSapGateway implements SapGateway {
  readonly mode = 'fake' as const;
  readonly enabled = true;

  async send(row: typeof sapOutbox.$inferSelect): Promise<SapGatewayResult> {
    return { status: 'POSTED', sapDocNumber: `FAKE-${row.id}` };
  }
}

/**
 * Order Sheet dan receipt ditulis atomik ke staging; STAGED bukan posting SAP.
 */
export class MssqlStagingGateway implements SapGateway {
  readonly supportedDocTypes = ['ORDER', 'ORDER_CANCEL', 'GR'] as const;
  constructor(private readonly staging: StagingDbService = new StagingDbService()) {}
  readonly mode = 'mssql' as const;

  get enabled(): boolean {
    return readStagingConfig().STAGING_PUSH_ENABLED;
  }

  async send(row: typeof sapOutbox.$inferSelect): Promise<SapGatewayResult> {
    if (!this.enabled) throw new Error('Pengiriman ke SAP belum diaktifkan.');
    if (row.docType === 'ORDER' || row.docType === 'ORDER_CANCEL') {
      await stageSapOrder(this.staging, row.payload, row.docType === 'ORDER_CANCEL');
      return { status: 'STAGED' };
    }
    if (row.docType === 'GR') {
      if (row.sourceTable !== 'TT_RECEIPT_H') throw new StagingGrValidationError('GR harus berasal dari sesi receiving ARES');
      await stageSapGr(this.staging, row.payload);
      return { status: 'STAGED' };
    }
    throw new Error(`Jenis dokumen ${row.docType} belum didukung gateway staging.`);
  }

  async readGrResults(receiptNos: readonly string[]): Promise<Map<string, StagingGrRow>> {
    return readSapGrResults(await this.staging.connect(), receiptNos);
  }
}
