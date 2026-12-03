import { BadRequestException } from '@nestjs/common';
import type { Request } from 'express';

export interface PlantActor {
  userId: number;
  plantId: number | null;
  role?: string | null;
}

export function plantScope(actor: Pick<PlantActor, 'plantId' | 'role'>): number | undefined {
  if (actor.role === 'admin') return undefined;
  if (actor.plantId == null) throw new BadRequestException('Akun Anda belum terhubung ke pabrik');
  return actor.plantId;
}

export function userActor(req: Request): PlantActor {
  const p = req.principal;
  if (p?.kind !== 'user') throw new BadRequestException('Aksi ini hanya untuk akun user');
  const actor = { userId: p.sub, plantId: p.plantId, role: p.role };
  plantScope(actor);
  return actor;
}
