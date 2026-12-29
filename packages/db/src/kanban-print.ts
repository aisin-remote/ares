import { eq } from 'drizzle-orm';
import type { Database, Transaction } from './client';
import { settings } from './schema/index';

export const KANBAN_PRINT_KEY = 'KANBAN_PRINT_TIMING';

export async function canPrintBeforeShipment(db: Database | Transaction): Promise<boolean> {
  const [row] = await db.select({ value: settings.value }).from(settings)
    .where(eq(settings.key, KANBAN_PRINT_KEY)).limit(1);
  return row?.value === 'ON_ISSUE';
}
