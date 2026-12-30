import { index, int, mysqlEnum, mysqlTable, text, timestamp, uniqueIndex, varchar } from 'drizzle-orm/mysql-core';
import { SYSTEM_LOG_LEVELS } from '@ares/contracts';
import { fk, pk, timestamps } from './_shared';
import { users } from './org';

/**
 * F-55: error, permintaan yang ditolak, dan hasil proses otomatis.
 *
 * Error yang sama digabung ke satu baris selama belum selesai: OPEN_KEY unik
 * menaikkan HITS, lalu dikosongkan saat selesai supaya kejadian berikutnya
 * menjadi baris baru. CREATED_AT = pertama kali terjadi.
 */
export const systemLogs = mysqlTable(
  'TT_SYSTEM_LOG',
  {
    id: pk(),
    level: mysqlEnum('LEVEL', SYSTEM_LOG_LEVELS).notNull(),
    /** Nama job, 'api', 'web', atau nama service. */
    source: varchar('SOURCE', { length: 64 }).notNull(),
    /** Alamat permintaan (tanpa nilai ID) untuk source 'api' dan 'web'. */
    path: varchar('PATH', { length: 200 }),
    /** Dokumen terkait, penamaannya sama dengan TT_AUDIT_LOG. */
    entity: varchar('ENTITY', { length: 64 }),
    entityId: varchar('ENTITY_ID', { length: 64 }),
    message: varchar('MESSAGE', { length: 500 }).notNull(),
    detail: text('DETAIL'),
    userId: fk('USER_ID').references(() => users.id),
    openKey: varchar('OPEN_KEY', { length: 64 }),
    hits: int('HITS').notNull().default(1),
    lastAt: timestamp('LAST_AT').notNull().defaultNow(),
    resolvedAt: timestamp('RESOLVED_AT'),
    /** Kosong bila pulih sendiri karena prosesnya sudah berhasil lagi. */
    resolvedById: fk('RESOLVED_BY_ID').references(() => users.id),
    ...timestamps,
  },
  (t) => [
    uniqueIndex('TT_SYSTEM_LOG_OPEN_UNIQUE').on(t.openKey),
    index('TT_SYSTEM_LOG_LEVEL_IDX').on(t.level, t.resolvedAt, t.lastAt),
    index('TT_SYSTEM_LOG_LAST_IDX').on(t.lastAt),
  ],
);
