import type { WorkerInfo } from './protocol.js';

export const containerOperations = ['start','restart','stop'] as const;
export type ContainerOperation = typeof containerOperations[number];
export type ContainerResult = 'started' | 'stopped' | 'restarted' | 'busy' | 'changed' | 'unchanged' | 'failed';

export function occupied(w: WorkerInfo) {
  return w.status === 'working' || w.status === 'needs_input';
}

export function eligible(w: WorkerInfo, operation: ContainerOperation, interrupt: boolean) {
  if (w.runtime !== 'docker' || w.kind !== 'agent' || w.status === 'starting') return false;
  const stopped = w.paused || w.status === 'offline' || w.status === 'exited';
  if (operation === 'start') return !!stopped && !occupied(w);
  return !stopped && (!occupied(w) || interrupt);
}

// Reject a stale selection, including a different turn that has the same displayed status.
export function containerSnapshot(w: WorkerInfo) {
  return JSON.stringify([w.id, w.createdAt, w.name, w.status, !!w.paused, w.sessionId, w.workingSince, w.lastInput?.at]);
}
