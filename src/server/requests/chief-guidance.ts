import type { OfficeBinding,RequestRow } from './contract.js';
import type { TrackerObservation } from './completion.js';
import { policyHash } from './policy.js';
import type { RequestStore } from './store.js';

/** Advisory only. A notification can become stale before the chief even sees it. */
export function chiefGuidance(store:RequestStore,b:OfficeBinding,r:RequestRow,live?:TrackerObservation,validatorRefresh=false) {
  const stop='Pause and report the blocker. Do not take, revise or repeat an effect.';
  const read='Use the latest office_request read for this same request. On REVISION_CONFLICT read again and reassess; never retry blindly.';
  const pages=' Review ALL clarifications first. While clarificationsNext is not null, read with arguments.clarificationAfter set to that cursor. Restart at the first page if sequence changes.';
  const advice=(action:string)=>read+' '+action;
  if(live&&(live.freshness!=='current'||!live.facts||live.facts.state!==r.issue?.state||
    (r.issue?.contentHash&&live.facts.contentHash!==r.issue.contentHash)))return advice(stop);
  if(r.issue?.state!=='open'||r.execution==='uncertain'||(r.acceptedBy&&r.acceptedBy!==b.chief))
    return advice(stop);
  if(store.effects(r.id).some(e=>e.operation!=='notify-chief'&&e.state!=='done'&&e.operation!=='publish'))return advice(stop);
  if(b.policy.publication==='verified-git-target'&&(r.publication||r.pr?.state==='merged'||r.delivery)){
    if(r.anomaly||r.blocked||r.execution!=='publishing'||r.publication?.state!=='verified'||!r.publication.receipt||
      r.pr?.state!=='merged'||r.publication.merge!==r.pr.merge||r.publication.receipt.merge!==r.pr.merge||
      r.policyHash!==policyHash(b.policy)||r.acceptedBy!==b.chief)
      return advice('Post-merge: wait for verified publication or report the blocker. Never merge or publish again.');
    return advice(r.delivery?'Delivery already attested. Only complete with arguments:{} using the latest sequence.':
      'Only verify the receipt and deliver per deliveryContract, then read the current sequence and complete. Never merge or publish again.');
  }
  if(r.anomaly==='CLARIFICATION_REQUIRES_REVIEW'&&r.execution==='stopped'&&r.acceptedBy===b.chief){
    const changed=r.policyHash!==policyHash(b.policy);
    return advice('ALREADY accepted. Never call take again.'+pages+
      (changed?' Policy changed: stop unless adoption of this exact revision is explicitly authorized.':'')+
      ' If acceptable and authorized, call office_request with operation="revise", request="'+r.id+
      '", sequence from the latest read and arguments={}. This closes any open PR and invalidates prior approvals.'+
      ' Only after success read again, delegate the current team on the same issue and obtain fresh attestations. No second clarification is needed.');
  }
  if(validatorRefresh&&live?.freshness==='current'&&!r.anomaly&&r.execution==='working'&&r.acceptedBy===b.chief&&r.policyHash!==policyHash(b.policy))
    return advice('Validator update authorized for this exact sequence. Call refresh-base with arguments={} on this request. Read again and delegate for a fresh draft and all new attestations. Never take or revise.');
  if(r.anomaly||r.policyHash!==policyHash(b.policy))return advice(stop);
  if(!r.acceptedBy&&r.execution==='awaiting-chief'&&!r.pr&&r.criteria.length)
    return advice('Not yet accepted.'+pages+' Check sources at take. Use take once with the latest sequence. If required sources are unavailable report the gap and stop.');
  if(r.acceptedBy===b.chief&&['working','review'].includes(r.execution)){
    if(r.blocked)return advice('Check blocked.action. Do not take or revise to retry a failed step.');
    if(r.pr?.state==='closed'&&!r.changes)return advice('Resume writing on this issue. Leave the rejected PR closed. Require fresh attestations before a new PR. Do not take or revise.');
    return advice('Continue the current phase of this accepted request. Do not take or revise.');
  }
  return advice(stop);
}
