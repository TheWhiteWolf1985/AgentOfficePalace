import { check, text, type OfficeBinding, type Provider, type RequestRow } from './contract.js';
import { policyHash } from './policy.js';
import { RequestStore } from './store.js';
import { withRequestEffect } from './effects.js';
import { fingerprint } from './security.js';
import { observeRequestTracker } from './completion.js';

export interface Executor { id: string; office: string; role: 'chief' | 'analyst' | 'editor' | 'writer'; authorized: () => boolean }
/** Called by trusted application services, never exposed as an external MCP operation. */
export class RequestWorkflow {
  constructor(protected store: RequestStore, protected provider: Provider, protected binding: OfficeBinding, protected instance: string, protected now = Date.now) {}
  async assertOwner(){await this.provider.assertOwner(this.binding,this.instance);}
  async deliveredFile(_row:RequestRow,_file:string,_offset:number):Promise<unknown>{check(false,'DELIVERY_CONTENT_UNAVAILABLE',409);}
  async trackerObservation(row:RequestRow){return observeRequestTracker(this.provider,this.binding,row);}
  async readArtifact(artifact:NonNullable<RequestRow['artifact']>) {
    check(this.provider.readArtifact,'ARTIFACT_CONTENT_UNAVAILABLE',409);return this.provider.readArtifact(this.binding,artifact);
  }
  protected row(id: string) { const r=this.store.get(id);check(r && r.office===this.binding.id,'NOT_FOUND',404);return r; }
  protected actor(actor: Executor, role?: Executor['role']) {
    check(actor.authorized() && actor.office===this.binding.id && (!role || actor.role===role),'FORBIDDEN',403);
    if (role==='chief') check(actor.id===this.binding.chief,'FORBIDDEN',403);
  }
  protected effectActor(id:string,sequence:number,actor:Executor,role?:Executor['role']) {
    this.actor(actor,role);check(this.row(id).sequence===sequence,'REVISION_CONFLICT',409);
  }
  protected current(r: RequestRow) {
    check(!r.anomaly && r.policyHash===policyHash(this.binding.policy),'RECONCILIATION_REQUIRED',409);
    check(r.issue?.state==='open','TRACKER_NOT_OPEN',409);
  }
  protected async fresh(r:RequestRow) {
    check(r.issue,'NOT_REGISTERED',409);const issue=await this.provider.issue(this.binding,r.issue.number);
    check(issue.issueId===r.issue.issueId&&issue.repositoryId===this.binding.repositoryId&&issue.server===this.binding.server,'TRACKER_BINDING_MISMATCH',409);
    check(issue.state==='open','TRACKER_NOT_OPEN',409);
    check(!r.issue.contentHash||r.issue.contentHash===issue.contentHash,'TRACKER_CONTENT_CHANGED',409);
    if(r.linkedIssue!==undefined){check(this.provider.recordNote,'LINK_NOT_SUPPORTED',409);await this.provider.recordNote(this.binding,r.linkedIssue,r.id,this.linkText(r),false,'link');}
  }
  private linkText(r:RequestRow){return 'Policy: '+r.policyHash+'\n\nSuccess criteria:\n'+r.criteria.map(c=>'- '+c).join('\n');}
  async register(id: string, reauthorize: () => void, linkedNumber?: number) {
    check(!this.store.registering.has(id),'REQUEST_IN_FLIGHT',409);this.store.registering.add(id);
    try { return await this.registerOnce(id,reauthorize,linkedNumber); }
    finally { this.store.registering.delete(id); }
  }
  private async registerOnce(id: string, reauthorize: () => void, linkedNumber?: number) {
    let r=this.row(id); const effect=this.store.effects(id).find(e=>e.operation==='register' && e.state!=='done');
    linkedNumber??=r.linkedIssue;
    if (!effect) return r;
    reauthorize();await this.provider.assertOwner(this.binding,this.instance);reauthorize();
    const claimed=effect.state==='prepared'&&this.store.claimEffect(effect.id);
    check(effect.state!=='prepared'||claimed,'REQUEST_IN_FLIGHT',409);
    try {
      let found = linkedNumber === undefined ? await this.provider.findIssue(this.binding,r.id) : [await this.provider.issue(this.binding,linkedNumber)];
      check(found.length<=1,'REMOTE_OUTCOME_UNCERTAIN',409);
      if (!found.length) {
        // A started request may have reached the provider. Never blindly repeat a lost POST.
        check(claimed,'REMOTE_OUTCOME_UNCERTAIN',409);
        reauthorize();await this.provider.assertOwner(this.binding,this.instance);reauthorize();
        found=[await withRequestEffect(this.binding,reauthorize,()=>this.provider.createIssue(this.binding,r.id,r.title,{criteria:r.criteria,policyHash:r.policyHash}))];
      }
      const issue=found[0];
      check(issue.state==='open' && issue.server===this.binding.server && issue.repositoryId===this.binding.repositoryId && Number.isSafeInteger(issue.issueId),'TRACKER_BINDING_MISMATCH',409);
      if (linkedNumber===undefined) check(issue.marker===r.id,'TRACKER_BINDING_MISMATCH',409);
      else {
        check(this.provider.recordNote,'LINK_NOT_SUPPORTED',409);
        this.store.link(id,this.binding.server+'/'+this.binding.repositoryId,issue.issueId);
        await withRequestEffect(this.binding,reauthorize,()=>this.provider.recordNote!(this.binding,linkedNumber!,r.id,this.linkText(r),claimed,'link'));
      }
      reauthorize();
      this.store.db.transaction(()=>{
        this.store.link(id,this.binding.server+'/'+this.binding.repositoryId,issue.issueId);
        r=this.store.update(id,r.sequence,'registered',row=>{row.issue=issue;row.execution='awaiting-chief';delete row.anomaly;delete row.blocked;});
        this.store.effectState(effect.id,'done');
        this.store.enqueue(id,'notify-chief',{authorization:r.authorization,action:'submit',revision:r.revision});
      }).immediate();return r;
    } catch(e) {
      this.store.effectState(effect.id,'uncertain');
      r=this.row(id);this.store.update(id,r.sequence,'registration-uncertain',row=>{row.execution='uncertain';row.anomaly='REMOTE_OUTCOME_UNCERTAIN';});throw e;
    }
  }
  async take(id: string, sequence: number, actor: Executor) {
    this.actor(actor,'chief');const r=this.row(id);this.current(r);check(r.criteria.length>0 && r.execution==='awaiting-chief','INTAKE_NOT_READY',409);
    check(this.store.effects(id).filter(e=>e.operation==='clarify').every(e=>e.state==='done'),'CLARIFICATIONS_NOT_REGISTERED',409);
    await this.provider.assertOwner(this.binding,this.instance);await this.fresh(r);this.actor(actor,'chief');
    return this.store.db.transaction(()=>{
      const row=this.store.update(id,sequence,'chief-accepted',row=>{row.acceptedBy=actor.id;row.execution='working';delete row.blocked;});this.acknowledge(id);return row;
    }).immediate();
  }
  private acknowledge(id:string){for(const e of this.store.effects(id))if(e.operation==='notify-chief'&&e.state!=='done')this.store.effectState(e.id,'done');}
  async artifact(id: string, sequence: number, actor: Executor, artifact: NonNullable<RequestRow['artifact']>) {
    this.actor(actor);check(actor.role==='writer'||actor.role==='chief','FORBIDDEN',403);const current=this.row(id);this.current(current);
    await this.provider.assertOwner(this.binding,this.instance);await this.fresh(current);this.actor(actor);
    check(/^[a-f0-9]{40,64}$/.test(artifact.sha) && /^[a-f0-9]{64}$/.test(artifact.digest) &&
      /^[a-zA-Z0-9_./-]{1,200}$/.test(artifact.path) && !artifact.path.split('/').includes('..') && !artifact.path.startsWith('/'),'INVALID_ARTIFACT');
    return this.store.update(id,sequence,'artifact',row=>{
      check(row.execution==='working' && row.acceptedBy,'NOT_WORKING',409);
      row.artifact=artifact;row.approvals=[];delete row.delivery;
    });
  }
  async attest(id: string, sequence: number, actor: Executor, evidence: string) {
    this.actor(actor);check(actor.role==='analyst'||actor.role==='editor','FORBIDDEN',403);check(evidence.trim() && evidence.length<=2000,'EVIDENCE_REQUIRED');
    const stage=actor.role==='analyst'?'analysis':'editing';const r=this.row(id);this.current(r);
    check(r.artifact && r.execution==='working','NO_ARTIFACT',409);
    await this.provider.assertOwner(this.binding,this.instance);await this.fresh(r);this.actor(actor);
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
      const pr=await withRequestEffect(this.binding,()=>this.effectActor(id,sequence,actor,'chief'),()=>this.provider.openPr(this.binding,r.artifact!.sha,id+'/attempt/'+r.attempt));
      this.actor(actor,'chief');check(pr.sha===r.artifact!.sha,'ARTIFACT_CHANGED',409);
      return this.store.db.transaction(()=>{
        r=this.store.update(id,sequence,'pr-opened',row=>{row.pr=pr;row.execution='review';delete row.anomaly;});this.store.effectState(effect,'done');return r;
      }).immediate();
    } catch(e) { this.store.effectState(effect,'uncertain');r=this.row(id);this.store.update(id,r.sequence,'pr-uncertain',row=>{row.execution='uncertain';row.anomaly='REMOTE_OUTCOME_UNCERTAIN';});throw e; }
  }
  async reject(id: string, sequence: number, actor: Executor) {
    this.actor(actor,'chief');const r=this.row(id);this.current(r);check(r.sequence===sequence && r.pr?.state==='open','NO_OPEN_PR',409);
    await this.fresh(r);this.actor(actor,'chief');
    const reserved=this.store.reserve(id,sequence,'close-pr',{number:r.pr.id,sha:r.pr.sha});
    const effect=reserved.effect;sequence=reserved.row.sequence;this.store.effectState(effect,'started');
    try {
      await this.provider.assertOwner(this.binding,this.instance);this.actor(actor,'chief');
      await withRequestEffect(this.binding,()=>this.effectActor(id,sequence,actor,'chief'),()=>this.provider.closePr(this.binding,r.pr!.id,r.pr!.sha));this.actor(actor,'chief');
      return this.store.db.transaction(()=>{
        const next=this.store.update(id,sequence,'pr-rejected',row=>{row.pr!.state='closed';row.attempt++;row.execution='working';row.approvals=[];delete row.artifact;delete row.anomaly;});
        this.store.effectState(effect,'done');return next;
      }).immediate();
    } catch(e) { this.store.effectState(effect,'uncertain');const current=this.row(id);this.store.update(id,current.sequence,'reject-uncertain',row=>{row.execution='uncertain';row.anomaly='REMOTE_OUTCOME_UNCERTAIN';});throw e; }
  }
  async deliver(id: string, sequence: number, actor: Executor, evidence: Record<string,string>) {
    this.actor(actor,'chief');const r=this.row(id);this.current(r);this.reviewed(r);
    check(r.sequence===sequence && r.execution==='review' && r.pr && r.criteria.every(c=>typeof evidence[c]==='string' && evidence[c].trim())&&
      Object.keys(evidence).every(c=>r.criteria.includes(c)),'CRITERIA_NOT_ATTESTED',409);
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
  async stage(id:string,sequence:number,actor:Executor,file:string,content:string) {
    this.actor(actor);check(actor.role==='writer'||actor.role==='chief','FORBIDDEN',403);
    const r=this.row(id);this.current(r);check(r.execution==='working'&&r.acceptedBy&&this.provider.stageArtifact,'NOT_WORKING',409);
    check(file==='documents/'+id+'.md'&&Buffer.byteLength(content)<=16_000,'INVALID_ARTIFACT');text(content);
    await this.fresh(r);this.actor(actor);
    const reserved=this.store.reserve(id,sequence,'stage-artifact',{file,attempt:r.attempt,digest:fingerprint(content)});
    this.store.effectState(reserved.effect,'started');
    try {
      await this.provider.assertOwner(this.binding,this.instance);this.actor(actor);
      const artifact=await withRequestEffect(this.binding,()=>this.effectActor(id,reserved.row.sequence,actor),()=>this.provider.stageArtifact!(this.binding,id,r.attempt,file,content,r.artifact));this.actor(actor);
      return this.store.db.transaction(()=>{
        const row=this.store.update(id,reserved.row.sequence,'artifact-staged',row=>{
          row.artifact=artifact;row.approvals=[];delete row.delivery;delete row.anomaly;row.execution='working';});
        this.store.effectState(reserved.effect,'done');return row;
      }).immediate();
    }catch(error){this.store.effectState(reserved.effect,'uncertain');throw error;}
  }
  async merge(id:string,sequence:number,actor:Executor) {
    this.actor(actor,'chief');const r=this.row(id);this.current(r);this.reviewed(r);
    check(r.execution==='review'&&r.pr&&this.provider.mergePr,'NO_OPEN_PR',409);await this.fresh(r);this.actor(actor,'chief');
    const reserved=this.store.reserve(id,sequence,'merge-pr',{number:r.pr.id,sha:r.pr.sha});this.store.effectState(reserved.effect,'started');
    try {
      await this.provider.assertOwner(this.binding,this.instance);this.actor(actor,'chief');await withRequestEffect(this.binding,()=>this.effectActor(id,reserved.row.sequence,actor,'chief'),()=>this.provider.mergePr!(this.binding,r.pr!));
      this.actor(actor,'chief');return this.store.db.transaction(()=>{
        const row=this.store.update(id,reserved.row.sequence,'merge-observed',row=>{row.pr!.state='merged';row.execution='review';delete row.anomaly;});
        this.store.effectState(reserved.effect,'done');return row;
      }).immediate();
    }catch(error){this.store.effectState(reserved.effect,'uncertain');throw error;}
  }
  async complete(id:string,sequence:number,actor:Executor) {
    this.actor(actor,'chief');const r=this.row(id);this.current(r);this.reviewed(r);
    check(r.delivery&&r.pr?.state==='merged'&&this.provider.closeIssue,'DELIVERY_NOT_ATTESTED',409);
    await this.fresh(r);this.actor(actor,'chief');
    check(await this.provider.verifyPublication(this.binding,r.artifact!,r.pr),'PUBLICATION_NOT_VERIFIED',409);
    const reserved=this.store.reserve(id,sequence,'close-issue',{number:r.issue!.number});this.store.effectState(reserved.effect,'started');
    try {
      await this.provider.assertOwner(this.binding,this.instance);this.actor(actor,'chief');const issue=await withRequestEffect(this.binding,()=>this.effectActor(id,reserved.row.sequence,actor,'chief'),()=>this.provider.closeIssue!(this.binding,r.issue!));
      this.actor(actor,'chief');check(issue.state==='closed'&&issue.issueId===r.issue!.issueId,'CLOSE_NOT_VERIFIED',409);
      return this.store.db.transaction(()=>{
        const row=this.store.update(id,reserved.row.sequence,'tracker-closed-with-evidence',row=>{row.issue=issue;row.execution='stopped';delete row.anomaly;});
        this.store.effectState(reserved.effect,'done');return row;
      }).immediate();
    }catch(error){this.store.effectState(reserved.effect,'uncertain');throw error;}
  }
  async syncClarification(id:string,effectId:string,reauthorize:()=>void) {
    const r=this.row(id),effect=this.store.effects(id).find(e=>e.id===effectId&&e.operation==='clarify');
    check(effect&&effect.state!=='done'&&r.issue&&this.provider.recordNote,'CLARIFICATION_NOT_READY',409);
    reauthorize();await this.provider.assertOwner(this.binding,this.instance);reauthorize();
    const claimed=effect.state==='prepared'&&this.store.claimEffect(effect.id);check(effect.state!=='prepared'||claimed,'REQUEST_IN_FLIGHT',409);
    const payload=JSON.parse(effect.payload);
    try{
      await withRequestEffect(this.binding,reauthorize,()=>this.provider.recordNote!(this.binding,r.issue!.number,effect.id,'Request revision '+payload.revision+'\n\n'+payload.note,claimed));
      reauthorize();this.store.db.transaction(()=>{
        this.store.effectState(effect.id,'done');const current=this.row(id);this.store.update(id,current.sequence,'clarification-on-tracker',row=>{delete row.blocked;});
      }).immediate();
    }catch(error){this.store.effectState(effect.id,'uncertain');throw error;}
  }
  async revise(id:string,sequence:number,actor:Executor) {
    this.actor(actor,'chief');const r=this.row(id);
    check(r.acceptedBy===actor.id&&r.anomaly==='CLARIFICATION_REQUIRES_REVIEW'&&r.policyHash===policyHash(this.binding.policy),'REVISION_NOT_READY',409);
    check(this.store.effects(id).every(e=>e.operation==='notify-chief'||e.state==='done'),'RECONCILIATION_REQUIRED',409);await this.provider.assertOwner(this.binding,this.instance);await this.fresh(r);this.actor(actor,'chief');
    const reset=(row:RequestRow)=>{row.execution='working';row.attempt++;row.approvals=[];delete row.artifact;delete row.pr;delete row.delivery;delete row.anomaly;delete row.blocked;};
    if(r.pr?.state!=='open')return this.store.db.transaction(()=>{const row=this.store.update(id,sequence,'clarification-adopted',reset);this.acknowledge(id);return row;}).immediate();
    const reserved=this.store.reserve(id,sequence,'close-pr',{number:r.pr.id,sha:r.pr.sha},'CLARIFICATION_REQUIRES_REVIEW');this.store.effectState(reserved.effect,'started');
    try{
      await withRequestEffect(this.binding,()=>this.effectActor(id,reserved.row.sequence,actor,'chief'),()=>this.provider.closePr(this.binding,r.pr!.id,r.pr!.sha));
      this.actor(actor,'chief');return this.store.db.transaction(()=>{
        const row=this.store.update(id,reserved.row.sequence,'clarification-adopted',reset);this.store.effectState(reserved.effect,'done');this.acknowledge(id);return row;
      }).immediate();
    }catch(error){this.store.effectState(reserved.effect,'uncertain');throw error;}
  }
}
