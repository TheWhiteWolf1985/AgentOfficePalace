import { check, type OfficeBinding, type Provider, type RequestRow, type TrackerFacts } from './contract.js';
import { policyHash } from './policy.js';
import { documentation } from './changes.js';
import { canonical,fingerprint } from './security.js';

export type TrackerFreshness = 'current' | 'recorded' | 'unavailable' | 'unobserved';
export interface TrackerObservation { facts?: TrackerFacts; freshness: TrackerFreshness }
export const COMPLETION_CONTRACT = 'execution and technical describe processing only. Read completion.state for the derived request outcome. ' +
  'completed means the tracker closure and matching attested publication were verified; technical stopped then means processing has ended. ' +
  'pending or uncertain never means completed. An issue closure, merged PR or finished worker turn alone is insufficient.';

/** Observation only: never repairs the tracker or writes a second business outcome. */
export async function observeRequestTracker(provider: Provider, binding: OfficeBinding, row: RequestRow): Promise<TrackerObservation> {
  if (!row.issue) return { freshness: 'unobserved' };
  try {
    const facts = await provider.issue(binding, row.issue.number);
    check(facts.issueId === row.issue.issueId && facts.repositoryId === binding.repositoryId && facts.server === binding.server,
      'TRACKER_BINDING_MISMATCH', 409);
    return { facts, freshness: 'current' };
  } catch {
    return { facts: row.issue, freshness: 'unavailable' };
  }
}

/** A response projection, not a persisted status or an authorization decision. */
export function requestCompletion(row: RequestRow, binding: OfficeBinding, observation: TrackerObservation, failure?: string) {
  const { facts, freshness } = observation;
  const result = (state: 'completed' | 'pending' | 'uncertain', reason: string, explanation: string) => ({
    state, reason, explanation, basis: 'tracker-and-attested-publication', trackerFreshness: freshness,
    trackerObservedAt: facts?.observedAt ?? null, publicationObservedAt: row.delivery?.observedAt ?? null,
  });
  const uncertain = (reason: string) => result('uncertain', reason, 'Request completion cannot be verified; reconciliation or a current observation is required.');
  if (failure || row.anomaly || row.blocked) return uncertain(failure ?? row.anomaly ?? row.blocked!.code);
  if (row.policyHash !== policyHash(binding.policy)) return uncertain('POLICY_REVISION_CHANGED');
  if (freshness === 'unavailable') return uncertain('TRACKER_UNAVAILABLE');
  if (facts && (!row.issue || facts.issueId !== row.issue.issueId || facts.repositoryId !== binding.repositoryId || facts.server !== binding.server))
    return uncertain('TRACKER_BINDING_MISMATCH');
  if (freshness === 'current' && row.issue?.contentHash && facts?.contentHash !== row.issue.contentHash)
    return uncertain('TRACKER_CONTENT_CHANGED');
  if (facts?.state === 'closed' && !row.delivery) return uncertain('CLOSED_WITHOUT_ATTESTED_DELIVERY');
  if (!row.delivery) return result('pending', 'DELIVERY_NOT_ATTESTED', 'The request has no verified delivery and is not completed.');
  if (freshness !== 'current') return uncertain('CURRENT_TRACKER_OBSERVATION_REQUIRED');
  if (facts?.state !== 'closed') {
    if (row.issue?.state === 'closed') return uncertain('TRACKER_REOPENED');
    return result('pending', 'TRACKER_NOT_CLOSED', 'Publication is attested, but the tracker request is still open; completion is pending.');
  }
  if (row.issue?.state !== 'closed' || row.execution !== 'stopped') return uncertain('CLOSURE_NOT_RECONCILED');
  const artifact = row.artifact, delivery = row.delivery;
  if(binding.policy.publication==='verified-git-target'){
    const policy=documentation(binding),changes=row.changes,receipt=row.publication?.receipt,approval=row.chiefApproval;
    if(!changes||row.publication?.state!=='verified'||!receipt||receipt.merge!==row.pr?.merge||receipt.changeSet!==changes.digest||receipt.request!==row.id||
      receipt.revision!==row.revision||receipt.attempt!==row.attempt||!approval||approval.actor!==binding.chief||approval.actor===row.pr?.openedBy||
      approval.sha!==changes.sha||approval.revision!==row.revision||approval.policyHash!==row.policyHash||
      !(['writing','analysis','editing'] as const).every(stage=>new Set(row.approvals.filter(a=>a.stage===stage&&a.sha===changes.sha&&a.revision===row.revision&&a.policyHash===row.policyHash).map(a=>a.actor)).size>=policy.reviewers[stage]))
      return uncertain('TARGET_PUBLICATION_EVIDENCE_CONFLICT');
    const {digest,...body}=receipt;
    if(digest!==fingerprint(canonical(body))||canonical(receipt.files)!==canonical(changes.files.map(f=>({path:f.path,sha256:f.after}))))return uncertain('TARGET_PUBLICATION_EVIDENCE_CONFLICT');
  }
  const reviewed = binding.policy.required.every(stage => row.approvals.some(a => a.stage === stage &&
    a.revision === row.revision && a.policyHash === row.policyHash && a.sha === artifact?.sha));
  if (!artifact || row.acceptedBy !== binding.chief || row.pr?.state !== 'merged' || row.pr.sha !== artifact.sha ||
    delivery.sha !== artifact.sha || delivery.path !== artifact.path || delivery.digest !== artifact.digest || !reviewed ||
    !row.criteria.length || !row.criteria.every(c => typeof delivery.evidence[c] === 'string' && delivery.evidence[c].trim()))
    return uncertain('DELIVERY_EVIDENCE_CONFLICT');
  return result('completed', 'TRACKER_CLOSED_WITH_ATTESTED_DELIVERY',
    'The request is completed: tracker closure and matching attested publication are verified. Technical processing has ended.');
}
