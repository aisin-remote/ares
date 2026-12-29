import { z } from 'zod';

export const saveSapKanbanSchema = z.object({
  kanbanId: z.number().int().positive().nullable(),
  supplierId: z.string().trim().min(1).max(10),
  material: z.string().trim().min(1).max(18),
  qty: z.number().int('Qty harus angka bulat').min(1, 'Qty minimal 1').max(2_147_483_647),
  backNo: z.string().trim().min(1, 'Back number wajib diisi').max(6, 'Back number maksimal 6 karakter').optional(),
  expectedBackNo: z.string().trim().max(6).nullable(),
  expectedQty: z.number().int().min(-2_147_483_648).max(2_147_483_647).nullable(),
  rack: z.string().trim().max(15, 'Rak maksimal 15 karakter').nullable().optional(),
  boxType: z.string().trim().max(4, 'Kemasan maksimal 4 karakter').nullable().optional(),
  expectedRack: z.string().trim().max(15).nullable().optional(),
  expectedBoxType: z.string().trim().max(4).nullable().optional(),
}).strict();
export type SaveSapKanbanInput = z.infer<typeof saveSapKanbanSchema>;

export interface SapKanbanMasterRow {
  kanbanId: number | null;
  supplierId: string;
  supplierName: string | null;
  material: string;
  partNo: string;
  partName: string | null;
  uom: string | null;
  backNo: string | null;
  plant: string | null;
  slocTo: string | null;
  locations: string | null;
  boxType: string | null;
  rack: string | null;
  partQty?: number | null;
  qty: number | null;
  blockedReason: string | null;
}
export interface SapKanbanMasterList {
  rows: SapKanbanMasterRow[];
  page: number;
  total: number;
  totalPages: number;
}
export interface SaveSapKanbanResult {
  kanbanId: number;
  qty: number;
  backNo: string;
  localUpdated: boolean;
}
