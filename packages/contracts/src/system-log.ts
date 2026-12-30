import { z } from 'zod';

/** ERROR perlu ditangani; WARN permintaan yang ditolak aturan; INFO hasil proses otomatis. */
export const SYSTEM_LOG_LEVELS = ['ERROR', 'WARN', 'INFO'] as const;
export type SystemLogLevel = (typeof SYSTEM_LOG_LEVELS)[number];

/** PRD §9: log sistem disimpan 90 hari. */
export const SYSTEM_LOG_DAYS = 90;

export const resolveSystemLogSchema = z.object({
  ids: z.array(z.number().int().positive()).min(1, 'Pilih error yang sudah ditangani').max(100),
});
export type ResolveSystemLogInput = z.infer<typeof resolveSystemLogSchema>;

/** Error saat halaman web dirender; web hanya bisa membaca DB, jadi dititipkan ke API. */
export const webErrorSchema = z.object({
  path: z.string().max(200),
  message: z.string().min(1).max(500),
  detail: z.string().max(4000).nullable(),
});
export type WebErrorInput = z.infer<typeof webErrorSchema>;
