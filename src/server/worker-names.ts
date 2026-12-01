import type { WorkerName } from './workers/types.js';
import type { Ctx } from './office/context.js';

/** Closed floors still own their names. Unreadable state must not silently release them. */
export function buildingWorkerNames(ctx: Pick<Ctx,'building'|'floors'>): WorkerName[] {
  const names=new Map(ctx.building.agentNames().map(w=>[w.id,w]));
  for(const floor of ctx.floors.values())for(const w of floor.workers.list())names.set(w.id,w);
  return [...names.values()];
}
