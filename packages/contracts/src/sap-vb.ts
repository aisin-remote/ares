import { z } from 'zod';

/** Penerimaan di staging yang belum diproses program VB ke SAP. */
export const sapVbRunSchema = z.object({
  docs: z.array(z.object({
    pds: z.string().regex(/^[A-Za-z0-9-]{1,12}$/, 'Nomor penerimaan tidak valid'),
    seq: z.number().int().positive(),
  })).min(1, 'Tidak ada penerimaan yang dikirim').max(50),
});
export type SapVbRunInput = z.infer<typeof sapVbRunSchema>;
export type SapVbDoc = SapVbRunInput['docs'][number];
export interface SapVbPending extends SapVbDoc { supplier: string | null; parts: number; qty: number }
export interface SapVbStatus { enabled: boolean; pending: SapVbPending[]; error: string | null }
export interface SapVbResult { pds: string; sapDocNumber: string | null; error: string | null }
export interface SapVbJob { state: string; result: SapVbResult[] | null; error: string | null }
