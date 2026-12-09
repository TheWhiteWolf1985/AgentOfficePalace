import { check, RequestError, type ChangedFile, type OfficeBinding, type RequestRow } from './contract.js';
import { RequestWorkflow, type Executor } from './workflow.js';
import { RequestStore } from './store.js';
import { DocumentProvider } from './document-provider.js';
import { DocumentBlobs } from './document-blobs.js';
import { SshPublisher } from './publisher.js';
import { documentation, changeFiles, changeDigest, verifiedChanges, CHANGE_LIMITS } from './changes.js';
import { canonical, fingerprint } from './security.js';
import { withRequestEffect } from './effects.js';

/** Finite create/update profile. Legacy pilot stays in RequestWorkflow. */
export class DocumentWorkflow extends RequestWorkflow {
  constructor(store:RequestStore,readonly documents:DocumentProvider,binding:OfficeBinding,instance:string,
    readonly blobs:DocumentBlobs,readonly publisher:SshPublisher,now=Date.now){super(store,documents,binding,instance,now);documentation(binding);}
  private mutableRow(id:string){const r=this.row(id);if(r.anomaly==='EFFECT_IN_PROGRESS'||r.anomaly==='REMOTE_OUTCOME_UNCERTAIN'){
    const copy={...r};delete copy.anomaly;this.current(copy);
  }else this.current(r);return r;}
  private reviewedDocuments(r:RequestRow){
    check(r.changes&&r.artifact&&r.artifact.sha===r.changes.sha,'NO_CHANGESET',409);verifiedChanges(this.binding,r.changes);
    const p=documentation(this.binding);
    for(const stage of ['writing','analysis','editing'] as const){
      const actors=new Set(r.approvals.filter(a=>a.stage===stage&&a.revision===r.revision&&a.policyHash===r.policyHash&&a.sha===r.changes!.sha).map(a=>a.actor));
      check(actors.size>=p.reviewers[stage],'REVIEWS_REQUIRED',409);
    }
  }
  private reservation(id:string,sequence:number,operation:string,payload:Record<string,unknown>,actor:Executor){
    const row=this.mutableRow(id);check(row.sequence===sequence,'REVISION_CONFLICT',409);
    const command={...payload,actor:actor.id,role:actor.role,revision:row.revision,attempt:row.attempt};
    const pending=this.store.effects(id).filter(e=>e.state!=='done'&&!['notify-chief','publish'].includes(e.operation));
    if(pending.length){check(pending.length===1&&pending[0].operation===operation&&canonical(JSON.parse(pending[0].payload))===canonical(command),'RECONCILIATION_REQUIRED',409);
      return {row,effect:pending[0].id,fresh:false};}
    check(!row.anomaly,'RECONCILIATION_REQUIRED',409);const saved=this.store.reserve(id,sequence,operation,command);this.store.effectState(saved.effect,'started');
    return {...saved,fresh:true};
  }
  private fail(id:string,effect:string,error:unknown):never{
    this.store.effectState(effect,'uncertain');const row=this.row(id);
    this.store.update(id,row.sequence,'document-effect-uncertain',r=>{r.execution='uncertain';r.anomaly='REMOTE_OUTCOME_UNCERTAIN';});throw error;
  }
  private async prepare(row:RequestRow,actor:Executor){this.actor(actor);await this.documents.assertOwner(this.binding,this.instance);await this.fresh(row);this.actor(actor);}
  override async take(id:string,sequence:number,actor:Executor){
    this.actor(actor,'chief');const row=this.row(id);this.current(row);
    check(row.execution==='awaiting-chief'&&row.criteria.length>0&&this.store.effects(id).filter(e=>e.operation==='clarify').every(e=>e.state==='done'),'INTAKE_NOT_READY',409);
    await this.prepare(row,actor);const base=await this.documents.head(this.binding),target=await this.publisher.inspect(this.binding,this.instance);
    check(target.head===base,'TARGET_NOT_CURRENT',409);this.actor(actor,'chief');
    return this.store.db.transaction(()=>{const r=this.store.update(id,sequence,'document-chief-accepted',r=>{r.acceptedBy=actor.id;r.execution='working';r.documentBase=base;delete r.blocked;});
      for(const e of this.store.effects(id))if(e.operation==='notify-chief'&&e.state!=='done')this.store.effectState(e.id,'done');return r;}).immediate();
  }
  async source(id:string,actor:Executor,args:{file?:string;prefix?:string;after?:string;offset?:number;proposed?:boolean}){
    this.actor(actor);const row=this.row(id);check(row.documentBase,'INTAKE_NOT_READY',409);
    const sha=args.proposed?(check(row.changes,'NO_CHANGESET',409),row.changes.sha):row.documentBase;
    const result=args.file?await this.documents.git.read(this.binding,sha,args.file):await this.documents.git.entries(this.binding,sha,args.prefix,args.after);
    this.actor(actor);check(this.row(id).sequence===row.sequence,'REVISION_CONFLICT',409);
    if(!Buffer.isBuffer(result))return result;
    const offset=args.offset??0;check(Number.isSafeInteger(offset)&&offset>=0&&offset<=result.length,'INVALID_CURSOR');
    return {path:args.file,sha,bytes:result.length,sha256:fingerprint(result.toString('utf8')),offset,base64:result.subarray(offset,offset+CHANGE_LIMITS.chunkBytes).toString('base64'),
      next:offset+CHANGE_LIMITS.chunkBytes<result.length?offset+CHANGE_LIMITS.chunkBytes:null};
  }
  upload(id:string,sequence:number,actor:Executor,args:{digest:string;bytes:number;offset:number;base64:string}){
    this.actor(actor);check(actor.role==='writer'||actor.role==='chief','FORBIDDEN',403);const row=this.row(id);this.current(row);
    check(row.sequence===sequence&&row.execution==='working'&&row.documentBase,'NOT_WORKING',409);
    return this.blobs.upload(id,row.revision,row.attempt,args.digest,args.bytes,args.offset,args.base64);
  }
  async stageChanges(id:string,sequence:number,actor:Executor,input:ChangedFile[]){
    this.actor(actor);check(actor.role==='writer'||actor.role==='chief','FORBIDDEN',403);const row=this.mutableRow(id);
    check(row.documentBase&&row.acceptedBy&&(!row.pr||row.pr.state==='closed')&&!row.publication&&['working','uncertain'].includes(row.execution),'NOT_WORKING',409);const files=changeFiles(this.binding,input);
    await this.prepare(row,actor);const branch=await this.documents.branch(this.binding),reservation=this.reservation(id,sequence,'document-stage',{files},actor);
    try{
      const changes=await withRequestEffect(this.binding,()=>this.effectActor(id,reservation.row.sequence,actor),()=>this.documents.git.stage(this.binding,id,row.attempt,row.documentBase!,
        branch,files,digest=>this.blobs.read(id,row.revision,row.attempt,digest),actor.id,row.changes));
      return this.finishStage(id,reservation.row.sequence,reservation.effect,changes);
    }catch(error){return this.fail(id,reservation.effect,error);}
  }
  private finishStage(id:string,sequence:number,effect:string,changes:NonNullable<RequestRow['changes']>){
    return this.store.db.transaction(()=>{const r=this.store.update(id,sequence,'changeset-staged',r=>{r.changes=changes;r.artifact={sha:changes.sha,path:'changeset:'+changes.digest,digest:changes.digest};
      r.execution='working';r.approvals=[];delete r.pr;delete r.chiefApproval;delete r.delivery;delete r.anomaly;delete r.blocked;});this.store.effectState(effect,'done');return r;}).immediate();
  }
  override async stage():Promise<RequestRow>{throw new RequestError('USE_DOCUMENT_CHANGESET',409);}
  override async artifact():Promise<RequestRow>{throw new RequestError('USE_DOCUMENT_CHANGESET',409);}
  override async attest(id:string,sequence:number,actor:Executor,evidence:string){
    this.actor(actor);check(['writer','analyst','editor'].includes(actor.role),'FORBIDDEN',403);const row=this.row(id);this.current(row);
    check(row.changes&&row.execution==='working'&&!row.pr&&evidence.trim()&&evidence.length<=2000,'NO_CHANGESET',409);await this.prepare(row,actor);
    const stage=actor.role==='writer'?'writing':actor.role==='analyst'?'analysis':'editing';
    const policy=documentation(this.binding),prior=stage==='writing'?[]:stage==='analysis'?['writing'] as const:['writing','analysis'] as const;
    for(const required of prior)check(new Set(row.approvals.filter(a=>a.stage===required&&a.sha===row.changes!.sha&&a.revision===row.revision&&a.policyHash===row.policyHash).map(a=>a.actor)).size>=policy.reviewers[required],'PRIOR_REVIEWS_REQUIRED',409);
    return this.store.update(id,sequence,'document-attested',r=>{r.approvals=r.approvals.filter(a=>a.stage!==stage||a.actor!==actor.id);
      r.approvals.push({stage,actor:actor.id,revision:r.revision,policyHash:r.policyHash,sha:r.changes!.sha,evidence});});
  }
  override async finalPr(id:string,sequence:number,actor:Executor){
    this.actor(actor,'editor');const row=this.mutableRow(id);this.reviewedDocuments(row);check(!row.pr&&!row.publication,'NO_CHANGESET',409);await this.prepare(row,actor);
    check(row.approvals.some(a=>a.stage==='editing'&&a.actor===actor.id&&a.sha===row.changes!.sha&&a.revision===row.revision&&a.policyHash===row.policyHash),'EDITOR_ATTESTATION_REQUIRED',409);
    const saved=this.reservation(id,sequence,'document-pr',{sha:row.changes!.sha},actor);
    try{const pr=await withRequestEffect(this.binding,()=>this.effectActor(id,saved.row.sequence,actor,'editor'),()=>this.documents.openBy(this.binding,actor.id,row.changes!.sha,id+'/attempt/'+row.attempt,saved.fresh));
      return this.store.db.transaction(()=>{const r=this.store.update(id,saved.row.sequence,'editor-pr-opened',r=>{r.pr=pr;r.execution='review';delete r.anomaly;delete r.blocked;});this.store.effectState(saved.effect,'done');return r;}).immediate();
    }catch(error){return this.fail(id,saved.effect,error);}
  }
  async approve(id:string,sequence:number,actor:Executor){
    this.actor(actor,'chief');const row=this.mutableRow(id);this.reviewedDocuments(row);check(row.pr?.state==='open','NO_OPEN_PR',409);await this.prepare(row,actor);
    const saved=this.reservation(id,sequence,'document-approve',{sha:row.changes!.sha,pr:row.pr.id},actor);
    try{const review=await withRequestEffect(this.binding,()=>this.effectActor(id,saved.row.sequence,actor,'chief'),()=>this.documents.approveBy(this.binding,row,actor.id,saved.fresh));
      return this.store.db.transaction(()=>{const r=this.store.update(id,saved.row.sequence,'chief-pr-approved',r=>{r.chiefApproval={actor:actor.id,sha:r.changes!.sha,revision:r.revision,policyHash:r.policyHash,review};r.execution='review';delete r.anomaly;delete r.blocked;});this.store.effectState(saved.effect,'done');return r;}).immediate();
    }catch(error){return this.fail(id,saved.effect,error);}
  }
  override async merge(id:string,sequence:number,actor:Executor){
    this.actor(actor,'chief');const row=this.mutableRow(id);this.reviewedDocuments(row);check(row.chiefApproval&&row.pr?.state==='open','CHIEF_APPROVAL_REQUIRED',409);await this.prepare(row,actor);
    check(!this.store.audit(this.binding.id).some(i=>i.row.id!==id&&i.row.publication&&i.row.issue?.state!=='closed'),'PUBLISHER_PREVIOUS_DELIVERY_PENDING',409);
    const saved=this.reservation(id,sequence,'document-merge',{sha:row.changes!.sha,pr:row.pr.id},actor);
    try{const merge=await withRequestEffect(this.binding,()=>this.effectActor(id,saved.row.sequence,actor,'chief'),()=>this.documents.mergeBy(this.binding,row,actor.id,saved.fresh));
      return this.store.db.transaction(()=>{const r=this.store.update(id,saved.row.sequence,'merge-publication-enqueued',r=>{r.pr!.state='merged';r.pr!.merge=merge;r.publication={target:documentation(this.binding).target,merge,state:'pending'};
        r.execution='publishing';delete r.anomaly;delete r.blocked;});this.store.effectState(saved.effect,'done');this.store.enqueue(id,'publish',{revision:r.revision,attempt:r.attempt,merge});return r;}).immediate();
    }catch(error){return this.fail(id,saved.effect,error);}
  }
  async publish(id:string,authorize:()=>void){
    const row=this.row(id),effects=this.store.effects(id).filter(e=>e.operation==='publish'&&e.state!=='done');
    check(effects.length===1&&row.publication&&row.pr?.state==='merged','PUBLICATION_NOT_READY',409);const effect=effects[0];
    authorize();await this.documents.assertOwner(this.binding,this.instance);await this.fresh(row);authorize();this.store.effectState(effect.id,'started');
    try{const receipt=await this.publisher.apply('publish',this.binding,this.instance,row,authorize);authorize();
      return this.store.db.transaction(()=>{const r=this.store.update(id,row.sequence,'target-publication-verified',r=>{r.publication!.receipt=receipt;r.publication!.state='verified';r.execution='publishing';delete r.publication!.error;delete r.blocked;});this.store.effectState(effect.id,'done');return r;}).immediate();
    }catch(error){this.store.effectState(effect.id,'uncertain');const current=this.row(id);
      this.store.update(id,current.sequence,'target-publication-blocked',r=>{r.publication!.state='blocked';r.publication!.error=error instanceof RequestError?error.code:'PUBLISHER_UNAVAILABLE';});throw error;}
  }
  override async deliver(id:string,sequence:number,actor:Executor,evidence:Record<string,string>){
    this.actor(actor,'chief');const row=this.row(id);this.current(row);this.reviewedDocuments(row);
    check(row.publication?.state==='verified'&&row.pr?.state==='merged'&&row.criteria.every(c=>evidence[c]?.trim())&&Object.keys(evidence).every(c=>row.criteria.includes(c)),'CRITERIA_NOT_ATTESTED',409);
    await this.prepare(row,actor);await this.publisher.apply('verify',this.binding,this.instance,row);this.actor(actor,'chief');
    return this.store.update(id,sequence,'chief-delivery-attested',r=>{r.delivery={...r.artifact!,evidence,observedAt:this.now()};delete r.blocked;});
  }
  override async complete(id:string,sequence:number,actor:Executor){
    this.actor(actor,'chief');const row=this.mutableRow(id);this.reviewedDocuments(row);check(row.delivery&&row.publication?.state==='verified'&&row.pr?.state==='merged','DELIVERY_NOT_ATTESTED',409);
    await this.documents.assertOwner(this.binding,this.instance);await this.publisher.apply('verify',this.binding,this.instance,row);this.actor(actor,'chief');
    const saved=this.reservation(id,sequence,'document-close',{issue:row.issue!.number},actor);
    try{const current=await this.documents.issue(this.binding,row.issue!.number);check(current.issueId===row.issue!.issueId&&current.contentHash===row.issue!.contentHash,'TRACKER_BINDING_MISMATCH',409);
      const issue=current.state==='closed'?current:await withRequestEffect(this.binding,()=>this.effectActor(id,saved.row.sequence,actor,'chief'),()=>this.documents.closeIssue(this.binding,current));
      this.actor(actor,'chief');check(issue.state==='closed','CLOSE_NOT_VERIFIED',409);
      return this.store.db.transaction(()=>{const r=this.store.update(id,saved.row.sequence,'tracker-closed-with-target-evidence',r=>{r.issue=issue;r.execution='stopped';delete r.anomaly;delete r.blocked;});this.store.effectState(saved.effect,'done');return r;}).immediate();
    }catch(error){return this.fail(id,saved.effect,error);}
  }
  override async reject(id:string,sequence:number,actor:Executor){
    this.actor(actor,'chief');const row=this.mutableRow(id);check(row.pr?.state==='open'&&!row.publication,'NO_OPEN_PR',409);await this.prepare(row,actor);
    const saved=this.reservation(id,sequence,'document-reject',{sha:row.pr.sha,pr:row.pr.id},actor);
    try{await withRequestEffect(this.binding,()=>this.effectActor(id,saved.row.sequence,actor,'chief'),()=>this.documents.closePr(this.binding,row.pr!.id,row.pr!.sha));
      return this.store.db.transaction(()=>{const r=this.store.update(id,saved.row.sequence,'changeset-rejected',r=>{r.pr!.state='closed';r.attempt++;r.execution='working';r.approvals=[];
        delete r.artifact;delete r.changes;delete r.chiefApproval;delete r.publication;delete r.anomaly;delete r.blocked;});this.store.effectState(saved.effect,'done');return r;}).immediate();
    }catch(error){return this.fail(id,saved.effect,error);}
  }
  override async revise(id:string,sequence:number,actor:Executor){
    check(!this.row(id).publication,'MERGED_REQUEST_IMMUTABLE',409);const result=await super.revise(id,sequence,actor);
    return this.store.update(id,result.sequence,'document-revision-reset',r=>{delete r.changes;delete r.chiefApproval;});
  }
  async refreshBase(id:string,sequence:number,actor:Executor){
    this.actor(actor,'chief');const row=this.row(id);this.current(row);check(row.execution==='working'&&(!row.pr||row.pr.state==='closed')&&!row.publication,'NOT_WORKING',409);
    await this.prepare(row,actor);const base=await this.documents.head(this.binding),target=await this.publisher.inspect(this.binding,this.instance);check(base===target.head,'TARGET_NOT_CURRENT',409);this.actor(actor,'chief');
    return this.store.update(id,sequence,'document-base-refreshed',r=>{r.documentBase=base;r.attempt++;r.approvals=[];delete r.changes;delete r.artifact;delete r.pr;delete r.chiefApproval;delete r.delivery;});
  }
  async recover(id:string,resolve:(id:string,row:RequestRow)=>Executor){
    const row=this.row(id),pending=this.store.effects(id).filter(e=>e.operation.startsWith('document-')&&e.state!=='done');
    if(!pending.length)return row;check(pending.length===1,'RECONCILIATION_REQUIRED',409);
    const effect=pending[0],args=JSON.parse(effect.payload);check(args.revision===row.revision&&args.attempt===row.attempt,'RECONCILIATION_REQUIRED',409);
    const actor=resolve(args.actor,row);check(actor.role===args.role,'FORBIDDEN',403);
    switch(effect.operation){
      case 'document-stage':return this.stageChanges(id,row.sequence,actor,args.files);
      case 'document-pr':return this.finalPr(id,row.sequence,actor);
      case 'document-approve':return this.approve(id,row.sequence,actor);
      case 'document-merge':return this.merge(id,row.sequence,actor);
      case 'document-close':return this.complete(id,row.sequence,actor);
      case 'document-reject':return this.reject(id,row.sequence,actor);
      default:throw new RequestError('RECONCILIATION_REQUIRED',409);
    }
  }
}
