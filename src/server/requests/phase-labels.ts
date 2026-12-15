import { check, fields, type OfficeBinding, type RequestRow } from './contract.js';

export const PHASE_KEYS = ['intake', 'writing', 'analysis', 'editing', 'approval', 'publication'] as const;
export type PhaseKey = typeof PHASE_KEYS[number];
export type IssuePhaseLabels = Record<PhaseKey, string> & { prefix: string; blocked: string };

export function validateIssueLabels(policy: IssuePhaseLabels) {
  const keys = [...PHASE_KEYS, 'prefix', 'blocked'] as const;
  fields(policy as unknown as Record<string, unknown>, keys);
  check(typeof policy.prefix === 'string' && /^[a-z][a-z0-9_-]{0,19}:$/.test(policy.prefix),
    'INVALID_TRACKER_PHASE_POLICY', 409);
  const names = PHASE_KEYS.map(key => policy[key]);
  check(names.every(name => typeof name === 'string' && /^[a-z0-9][a-z0-9:_-]{1,63}$/.test(name) &&
    name.startsWith(policy.prefix) && name.length > policy.prefix.length) &&
    new Set(names).size === PHASE_KEYS.length && typeof policy.blocked === 'string' &&
    /^[a-z0-9][a-z0-9_-]{1,63}$/.test(policy.blocked), 'INVALID_TRACKER_PHASE_POLICY', 409);
  return policy;
}

/** Labels represent durable facts, never authorizations. A rejected PR returns to writing. */
export function requestPhase(binding: OfficeBinding, row: RequestRow): PhaseKey {
  if (row.publication || row.pr?.state === 'merged') return 'publication';
  if (row.pr?.state === 'open') return 'approval';
  if (!row.acceptedBy) return 'intake';
  if (row.pr?.state === 'closed' || !row.changes) return 'writing';
  const policy = binding.policy.documentation;
  if (!policy) return 'writing';
  const passed = (stage: 'writing' | 'analysis') => new Set(row.approvals.filter(approval =>
    approval.stage === stage && approval.revision === row.revision && approval.policyHash === row.policyHash &&
    approval.sha === row.changes!.sha).map(approval => approval.actor)).size >= policy.reviewers[stage];
  if (!passed('writing')) return 'writing';
  return passed('analysis') ? 'editing' : 'analysis';
}

export function expectedPhaseLabels(binding: OfficeBinding, row: RequestRow): string[] {
  const policy = binding.policy.issueLabels;
  if (!policy || row.issue?.state !== 'open') return [];
  const blocked = row.blocked || row.publication?.state === 'blocked' ||
    (row.anomaly && row.anomaly !== 'EFFECT_IN_PROGRESS');
  return [policy[requestPhase(binding, row)], ...(blocked ? [policy.blocked] : [])];
}
