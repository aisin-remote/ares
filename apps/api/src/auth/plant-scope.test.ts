import { describe, expect, it } from 'vitest';
import type { Request } from 'express';
import { plantScope, userActor } from './plant-scope';

describe('plant scope', () => {
  it('Admin can access all plants, including without an assigned plant', () => {
    expect(plantScope({ role: 'admin', plantId: 1 })).toBeUndefined();
    expect(plantScope({ role: 'admin', plantId: null })).toBeUndefined();
  });

  it('other roles retain their assigned plant and cannot omit it', () => {
    for (const role of ['ppic', 'warehouse', 'supplier', null, undefined]) {
      expect(plantScope({ role, plantId: 2 })).toBe(2);
      expect(() => plantScope({ role, plantId: null })).toThrow('belum terhubung');
    }
  });

  it('uses the authenticated role rather than body or query role', () => {
    const request = {
      principal: { kind: 'user', sub: 10, plantId: 1, role: 'ppic' },
      body: { role: 'admin' }, query: { role: 'admin' },
    } as unknown as Request;
    expect(plantScope(userActor(request))).toBe(1);
    expect(() => userActor({ principal: { kind: 'device', plantId: 1 } } as Request)).toThrow('akun user');
  });
});
