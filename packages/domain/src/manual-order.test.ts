import { describe, expect, it } from 'vitest';
import { suggestManualDelivery } from './cutoff';
import { orderQuantityLimit } from './sap-po';

const calendar = { workdays: '1,2,3,4,5', leadDays: 1, arrivalTime: '09:00:00', holidayShift: 'AFTER' as const, holidays: [] as string[] };
describe('bantuan pengisian order manual', () => {
  it('mengikuti lead time, hari kirim, libur, dan pergantian tahun', () => {
    expect(suggestManualDelivery({ ...calendar, now: new Date('2026-12-02T03:00:00Z'), deliveryDays: '1,3,5' })?.deliveryDate).toBe('2026-12-04');
    expect(suggestManualDelivery({ ...calendar, now: new Date('2026-12-02T03:00:00Z'), deliveryDays: '1,3,5', holidays: ['2026-12-04'] })?.deliveryDate).toBe('2026-12-07');
    expect(suggestManualDelivery({ ...calendar, now: new Date('2026-12-31T03:00:00Z'), holidays: ['2027-01-01'], deliveryDays: '2,4' })?.deliveryDate).toBe('2027-01-05');
  });
  it('lead time nol tidak menyarankan jam kedatangan yang sudah lewat', () => {
    expect(suggestManualDelivery({ ...calendar, leadDays: 0, now: new Date('2026-12-02T00:00:00Z') })?.deliveryDate).toBe('2026-12-02');
    expect(suggestManualDelivery({ ...calendar, leadDays: 0, now: new Date('2026-12-02T03:00:00Z') })?.deliveryDate).toBe('2026-12-03');
  });
  it('batas box selalu bulat ke bawah dan tanpa kanban memakai jumlah satuan', () => {
    expect(orderQuantityLimit(300, 50, true)).toBe(6);
    expect(orderQuantityLimit(299, 50, true)).toBe(5);
    expect(orderQuantityLimit(49, 50, true)).toBe(0);
    expect(orderQuantityLimit(300, 1, false)).toBe(300);
    expect(orderQuantityLimit(300, 0, true)).toBe(0);
    expect(orderQuantityLimit(Number.NaN, 50, true)).toBe(0);
  });
});
