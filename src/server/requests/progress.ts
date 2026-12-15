import type { OfficeBinding, RequestRow } from './contract.js';
import type { RequestStore } from './store.js';

export function progress(store:RequestStore,b:OfficeBinding,r:RequestRow,completed=false) {
  const sha=r.changes?.sha??r.artifact?.sha;
  const current=(a:{revision:number;policyHash:string})=>a.revision===r.revision&&a.policyHash===r.policyHash;
  const reviewers=b.policy.documentation?.reviewers??{writing:0,analysis:1,editing:1};
  const reviews=(['writing','analysis','editing'] as const).map(stage=>{
    const actors=[...new Set(r.approvals.filter(a=>current(a)&&a.stage===stage&&a.sha===sha).map(a=>a.actor))];
    return {stage,actors,required:reviewers[stage]};
  });
  const pending=reviews.find(s=>s.actors.length<s.required);
  const event=store.lastEvent(r.id);
  const blocked=r.anomaly??r.blocked?.code??r.publication?.error;
  const phase=completed?'completed':blocked||r.execution==='uncertain'?'blocked':
    r.delivery?(r.issue?.state==='closed'?'closure-recorded':'awaiting-closure'):
    r.publication?.state==='verified'?'awaiting-delivery':
    r.publication||r.pr?.state==='merged'?'publishing':
    r.pr?.state==='open'?(r.chiefApproval?'awaiting-merge':'chief-review'):
    !r.issue?'registering':!r.acceptedBy?'awaiting-chief':
    !sha?(r.attempt>1?'rework':'writing'):pending?.stage??'awaiting-pr';
  return {phase,lastEvent:event?.kind??'received',at:event?.at??r.receivedAt,attempt:r.attempt,sha:sha??null,
    chief:r.acceptedBy??null,assigned:(r.delegates??[]).filter(current).map(({id,role})=>({id,role})),
    ...(r.blocked?.action&&!r.anomaly?{recovery:r.blocked.action}:{}),
    reviews,waitingFor:blocked??(pending&&phase===pending.stage?pending.required-pending.actors.length:null),
    pr:r.pr?.id??null};
}
