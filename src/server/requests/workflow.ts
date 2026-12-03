import { check, type OfficeBinding, type Provider, type RequestRow } from './contract.js';
import { policyHash } from './policy.js';
import { RequestStore } from './store.js';

export interface Executor { id: string; office: string; role: 'chief' | 'analyst' | 'editor' | 'writer'; authorized: () => boolean }
/** Called by trusted application services, never exposed as an external MCP operation. */
export class RequestWorkflow {
  constructor(private store: RequestStore, private provider: Provider, private binding: OfficeBinding, private instance: string, private now = Date.now) {}
  private row(id: string) { const r=this.store.get(id);check(r && r.office===this.binding.id,'NOT_FOUND',404);return r; }
  private actor(actor: Executor, role?: Executor['role']) {
    check(actor.authorized() && actor.office===this.binding.id && (!role || actor.role===role),'FORBIDDEN',403);
    if (role==='chief') check(actor.id===this.binding.chief,'FORBIDDEN',403);
  }
  private current(r: RequestRow) {
    check(!r.anomaly && r.policyHash===policyHash(this.binding.policy),'RECONCILIATION_REQUIRED',409);
    check(r.issue?.state==='open','TRACKER_NOT_OPEN',409);
  }
  private async fresh(r:RequestRow) {
    check(r.issue,'NOT_REGISTERED',409);const issue=await this.provider.issue(this.binding,r.issue.number);
    check(issue.issueId===r.issue.issueId&&issue.repositoryId===this.binding.repositoryId&&issue.server===this.binding.server,'TRACKER_BINDING_MISMATCH',409);
    check(issue.state==='open','TRACKER_NOT_OPEN',409);
  }
  async register(id: string, reauthorize: () => void, linkedNumber?: number) {
    check(!this.store.registering.has(id),'REQUEST_IN_FLIGHT',409);this.store.registering.add(id);
    try { return await this.registerOnce(id,reauthorize,linkedNumber); }
    finally { this.store.registering.delete(id); }
  }
  private async registerOnce(id: string, reauthorize: () => void, linkedNumber?: number) {
    let r=this.row(id); const effect=this.store.effects(id).find(e=>e.operation==='register' && e.state!=='done');
    if (!effect) return r;
    const claimed=effect.state==='prepared'&&this.store.claimEffect(effect.id);
    check(effect.state!=='prepared'||claimed,'REQUEST_IN_FLIGHT',409);
    reauthorize();await this.provider.assertOwner(this.binding,this.instance);reauthorize();
    try {
      let found = linkedNumber === undefined ? await this.provider.findIssue(this.binding,r.id) : [await this.provider.issue(this.binding,linkedNumber)];
      check(found.length<=1,'REMOTE_OUTCOME_UNCERTAIN',409);
      if (!found.length) {
        // A started request may have reached the provider. Never blindly repeat a lost POST.
        check(claimed,'REMOTE_OUTCOME_UNCERTAIN',409);
        reauthorize();await this.provider.assertOwner(this.binding,this.instance);reauthorize();
        found=[await this.provider.createIssue(this.binding,r.id,r.title)];
      }
      const issue=found[0];
      check(issue.state==='open' && issue.server===this.binding.server && issue.repositoryId===this.binding.repositoryId && Number.isSafeInteger(issue.issueId),'TRACKER_BINDING_MISMATCH',409);
      if (linkedNumber===undefined) check(issue.marker===r.id,'TRACKER_BINDING_MISMATCH',409);
      reauthorize();
      this.store.db.transaction(()=>{
        this.store.link(id,this.binding.server+'/'+this.binding.repositoryId,issue.issueId);
        r=this.store.update(id,r.sequence,'registered',row=>{row.issue=issue;row.execution='awaiting-chief';delete row.anomaly;});
        this.store.effectState(effect.id,'done');
      }).immediate();return r;
    } catch(e) {
      this.store.effectState(effect.id,'uncertain');
      r=this.row(id);this.store.update(id,r.sequence,'registration-uncertain',row=>{row.execution='uncertain';row.anomaly='REMOTE_OUTCOME_UNCERTAIN';});throw e;
    }
  }
  async take(id: string, sequence: number, actor: Executor) {
    this.actor(actor,'chief');const r=this.row(id);this.current(r);check(r.criteria.length>0 && r.execution==='awaiting-chief','INTAKE_NOT_READY',409);
    await this.fresh(r);this.actor(actor,'chief');
    return this.store.update(id,sequence,'chief-accepted',row=>{row.acceptedBy=actor.id;row.execution='working';});
  }
  artifact(id: string, sequence: number, actor: Executor, artifact: NonNullable<RequestRow['artifact']>) {
    this.actor(actor);this.current(this.row(id));
    check(/^[a-f0-9]{40,64}$/.test(artifact.sha) && /^[a-f0-9]{64}$/.test(artifact.digest) &&
      /^[a-zA-Z0-9_./-]{1,200}$/.test(artifact.path) && !artifact.path.split('/').includes('..') && !artifact.path.startsWith('/'),'INVALID_ARTIFACT');
    return this.store.update(id,sequence,'artifact',row=>{
      check(row.execution==='working' && row.acceptedBy,'NOT_WORKING',409);
      row.artifact=artifact;row.approvals=[];delete row.delivery;
    });
  }
  attest(id: string, sequence: number, actor: Executor, evidence: string) {
    this.actor(actor);check(actor.role==='analyst'||actor.role==='editor','FORBIDDEN',403);check(evidence.trim() && evidence.length<=2000,'EVIDENCE_REQUIRED');
    const stage=actor.role==='analyst'?'analysis':'editing';const r=this.row(id);this.current(r);
    check(r.artifact && r.execution==='working','NO_ARTIFACT',409);
    return this.store.update(id,sequence,'attested',row=>{
      row.approvals=row.approvals.filter(a=>a.stage!==stage || a.actor!==actor.id);
      row.approvals.push({stage,actor:actor.id,revision:row.revision,policyHash:row.policyHash,sha:row.artifact!.sha,evidence});
    });
  }
  private reviewed(r: RequestRow) {
    check(r.artifact && this.binding.policy.required.every(stage=>r.approvals.some(a=>a.stage===stage && a.revision===r.revision &&
      a.policyHash===r.policyHash && a.sha===r.artifact!.sha)),'REVIEWS_REQUIRED',409);
  }
  async finalPr(id: string, sequence: number, actor: Executor) {
    this.actor(actor,'chief');let r=this.row(id);this.current(r);this.reviewed(r);check(r.execution==='working' && r.sequence===sequence,'REVISION_CONFLICT',409);
    await this.fresh(r);this.actor(actor,'chief');
    const reserved=this.store.reserve(id,sequence,'open-pr',{sha:r.artifact!.sha,attempt:r.attempt});
    const effect=reserved.effect;sequence=reserved.row.sequence;
    this.store.effectState(effect,'started');
    try {
      await this.provider.assertOwner(this.binding,this.instance);this.actor(actor,'chief');
      const pr=await this.provider.openPr(this.binding,r.artifact!.sha,id+'/attempt/'+r.attempt);
      this.actor(actor,'chief');check(pr.sha===r.artifact!.sha,'ARTIFACT_CHANGED',409);
      r=this.store.update(id,sequence,'pr-opened',row=>{row.pr=pr;row.execution='review';delete row.anomaly;});this.store.effectState(effect,'done');return r;
    } catch(e) { this.store.effectState(effect,'uncertain');r=this.row(id);this.store.update(id,r.sequence,'pr-uncertain',row=>{row.execution='uncertain';row.anomaly='REMOTE_OUTCOME_UNCERTAIN';});throw e; }
  }
  async reject(id: string, sequence: number, actor: Executor) {
    this.actor(actor,'chief');const r=this.row(id);this.current(r);check(r.sequence===sequence && r.pr?.state==='open','NO_OPEN_PR',409);
    await this.fresh(r);this.actor(actor,'chief');
    const reserved=this.store.reserve(id,sequence,'close-pr',{number:r.pr.id,sha:r.pr.sha});
    const effect=reserved.effect;sequence=reserved.row.sequence;this.store.effectState(effect,'started');
    try {
      await this.provider.assertOwner(this.binding,this.instance);this.actor(actor,'chief');
      await this.provider.closePr(this.binding,r.pr.id,r.pr.sha);this.actor(actor,'chief');
      const next=this.store.update(id,sequence,'pr-rejected',row=>{row.pr!.state='closed';row.attempt++;row.execution='working';row.approvals=[];delete row.artifact;delete row.anomaly;});
      this.store.effectState(effect,'done');return next;
    } catch(e) { this.store.effectState(effect,'uncertain');const current=this.row(id);this.store.update(id,current.sequence,'reject-uncertain',row=>{row.execution='uncertain';row.anomaly='REMOTE_OUTCOME_UNCERTAIN';});throw e; }
  }
  async deliver(id: string, sequence: number, actor: Executor, evidence: Record<string,string>) {
    this.actor(actor,'chief');const r=this.row(id);this.current(r);this.reviewed(r);
    check(r.sequence===sequence && r.execution==='review' && r.pr && r.criteria.every(c=>typeof evidence[c]==='string' && evidence[c].trim()),'CRITERIA_NOT_ATTESTED',409);
    await this.fresh(r);this.actor(actor,'chief');
    await this.provider.assertOwner(this.binding,this.instance);this.actor(actor,'chief');
    check(await this.provider.verifyPublication(this.binding,r.artifact!,r.pr!),'PUBLICATION_NOT_VERIFIED',409);
    this.actor(actor,'chief');
    return this.store.update(id,sequence,'publication-observed',row=>{
      row.delivery={...row.artifact!,evidence,observedAt:this.now()};row.execution='publishing';
      // Publication evidence is recorded, not an independent closure of the business issue.
    });
  }
  async observe(id: string) {
    const r=this.row(id);check(r.issue,'NOT_REGISTERED',409);
    const issue=await this.provider.issue(this.binding,r.issue.number);
    check(issue.issueId===r.issue.issueId && issue.server===r.issue.server && issue.repositoryId===r.issue.repositoryId,'TRACKER_BINDING_MISMATCH',409);
    return this.store.update(id,r.sequence,'tracker-observed',row=>{
      row.issue=issue;if(issue.state==='closed'&&!row.delivery){row.anomaly='CLOSED_WITHOUT_ATTESTED_DELIVERY';row.execution='stopped';}
    });
  }
}
