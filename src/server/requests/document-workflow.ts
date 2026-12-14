import { backlinks, REGISTRY } from './wiki-metadata.js';
import type { OfficeValidators } from './validators.js';
import { check, text, type SourceSpec, RequestError, type ChangedFile, type OfficeBinding, type RequestRow } from './contract.js';
import { RequestWorkflow, type Executor } from './workflow.js';
import { RequestStore } from './store.js';
import { DocumentProvider } from './document-provider.js';
import { DocumentBlobs } from './document-blobs.js';
import { SshPublisher } from './publisher.js';
import { documentation, documentAllowed, changeFiles, changeDigest, verifiedChanges, CHANGE_LIMITS } from './changes.js';
import { canonical, fingerprint } from './security.js';
import { withRequestEffect } from './effects.js';
import { policyHash } from './policy.js';
import { deliveryEvidence } from './delivery-contract.js';
import { requestCompletion } from './completion.js';

/** Finite create/update profile. Legacy pilot stays in RequestWorkflow. */
export class DocumentWorkflow extends RequestWorkflow {
  constructor(store:RequestStore,readonly documents:DocumentProvider,binding:OfficeBinding,instance:string,
    readonly blobs:DocumentBlobs,readonly publisher:SshPublisher,now=Date.now,readonly validators?:OfficeValidators){super(store,documents,binding,instance,now);const p=documentation(binding);
      check(p.target===publisher.target.id&&publisher.target.remote===new URL(binding.repository+'.git',binding.server).href,'PUBLISHER_BINDING_MISMATCH',409);}
  private mutableRow(id:string,expectedAnomaly?:string){const r=this.row(id);if(r.anomaly==='EFFECT_IN_PROGRESS'||r.anomaly==='REMOTE_OUTCOME_UNCERTAIN'||expectedAnomaly&&r.anomaly===expectedAnomaly){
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
  private reservation(id:string,sequence:number,operation:string,payload:Record<string,unknown>,actor:Executor,expectedAnomaly?:string){
    const row=this.mutableRow(id,expectedAnomaly);check(row.sequence===sequence,'REVISION_CONFLICT',409);
    const command={...payload,actor:actor.id,role:actor.role,revision:row.revision,attempt:row.attempt};
    const pending=this.store.effects(id).filter(e=>e.state!=='done'&&!['notify-chief','publish'].includes(e.operation));
    if(pending.length){check(pending.length===1&&pending[0].operation===operation&&canonical(JSON.parse(pending[0].payload))===canonical(command),'RECONCILIATION_REQUIRED',409);
      const fresh=pending[0].state==='prepared';if(fresh)check(this.store.claimEffect(pending[0].id),'REQUEST_IN_FLIGHT',409);
      return {row,effect:pending[0].id,fresh};}
    check(!row.anomaly||row.anomaly===expectedAnomaly,'RECONCILIATION_REQUIRED',409);const saved=this.store.reserve(id,sequence,operation,command,expectedAnomaly);this.store.effectState(saved.effect,'started');
    return {...saved,fresh:true};
  }
  private fail(id:string,effect:string,error:unknown):never{
    this.store.effectState(effect,'uncertain');const row=this.row(id);
    this.store.update(id,row.sequence,'document-effect-uncertain',r=>{r.execution='uncertain';r.anomaly='REMOTE_OUTCOME_UNCERTAIN';});throw error;
  }
  private async prepare(row:RequestRow,actor:Executor){this.actor(actor);await this.documents.assertOwner(this.binding,this.instance);await this.fresh(row);this.actor(actor);}
  private async verifiedPublication(row:RequestRow){
    check(row.publication?.state==='verified'&&row.publication.receipt,'PUBLICATION_NOT_VERIFIED',409);
    check(row.acceptedBy===this.binding.chief&&row.chiefApproval?.actor===this.binding.chief&&row.chiefApproval.sha===row.changes?.sha&&
      row.chiefApproval.revision===row.revision&&row.chiefApproval.policyHash===row.policyHash&&row.pr?.sha===row.changes?.sha&&
      row.pr?.state==='merged'&&row.pr.merge===row.publication.merge&&row.pr.openedBy!==this.binding.chief,'PUBLICATION_EVIDENCE_CONFLICT',409);
    const receipt=await this.publisher.apply('verify',this.binding,this.instance,row);
    check(canonical(receipt)===canonical(row.publication.receipt),'PUBLICATION_RECEIPT_CHANGED',409);
  }
  private releaseTransit(id:string){try{this.blobs.release(id);}catch{try{this.store.event(id,'transfer-buffer-cleanup-pending',{});}catch{}console.warn('Office document transfer cleanup pending.');}}
  private proof(row:RequestRow){return {revision:row.revision,attempt:row.attempt,policyHash:row.policyHash,changes:row.changes,approvals:row.approvals,pr:row.pr,chiefApproval:row.chiefApproval};}
  override async deliveredFile(row:RequestRow,file:string,offset:number){
    check(row.office===this.binding.id&&row.delivery&&row.changes&&row.publication?.state==='verified','DELIVERY_NOT_ATTESTED',409);
    const item=row.changes.files.find(f=>f.path===file&&file!==REGISTRY);check(item,'NOT_FOUND',404);
    const bytes=await this.documents.git.read(this.binding,row.changes.sha,item.path);
    check(bytes.length===item.bytes&&fingerprint(bytes.toString('utf8'))===item.after,'DELIVERY_CONTENT_CHANGED',409);
    check(Number.isSafeInteger(offset)&&offset>=0&&offset<=bytes.length,'INVALID_CURSOR');
    const end=Math.min(offset+CHANGE_LIMITS.chunkBytes,bytes.length);
    return {path:item.path,sha:row.changes.sha,sha256:item.after,bytes:bytes.length,offset,base64:bytes.subarray(offset,end).toString('base64'),next:end<bytes.length?end:null};
  }
  private async checkSources(sources:SourceSpec[],base:string,actor:Executor){
    const status:NonNullable<RequestRow['sourceChecks']>['status']=[];
    const policy=documentation(this.binding);
    for(const s of sources){
      this.actor(actor,'chief');
      // Never query Git about a path outside the current read policy.
      try{documentAllowed(policy,s.file,false);}catch{status.push('restricted');continue;}
      try{await this.documents.git.read(this.binding,base,s.file);status.push('available');}
      catch(e){
        if(!(e instanceof RequestError))throw e;
        if(e.code==='SOURCE_MISSING')status.push('missing');
        else if(['SOURCE_NOT_REGULAR','DOCUMENT_NOT_UTF8'].includes(e.code))status.push('unreadable');
        else throw e;
      }
    }
    this.actor(actor,'chief');
    return {base,status};
  }
  override async take(id:string,sequence:number,actor:Executor,additional:SourceSpec[]=[]){
    this.actor(actor,'chief');const row=this.row(id);this.current(row);
    check(row.execution==='awaiting-chief'&&row.criteria.length>0&&this.store.effects(id).filter(e=>e.operation==='clarify').every(e=>e.state==='done'),'INTAKE_NOT_READY',409);
    await this.prepare(row,actor);check(await this.documents.branch(this.binding)===this.publisher.target.branch,'PUBLISHER_BRANCH_MISMATCH',409);
    const base=await this.documents.head(this.binding),target=await this.publisher.inspect(this.binding,this.instance);
    check(target.head===base,'TARGET_NOT_CURRENT',409);this.actor(actor,'chief');
    const sources=[...(row.sources??[]),...additional];
    check(sources.length<=20&&new Set(sources.map(s=>s.file)).size===sources.length,'INVALID_SOURCES');
    const sourceChecks=await this.checkSources(sources,base,actor);
    if(sources.some((s,i)=>s.required&&sourceChecks.status[i]!=='available')){
      return this.store.update(id,sequence,'source-integration-required',r=>{
        r.sources=sources;r.sourceChecks=sourceChecks;r.blocked={code:'REQUIRED_SOURCE_UNAVAILABLE',at:this.now()};
      });
    }
    return this.store.db.transaction(()=>{const r=this.store.update(id,sequence,'document-chief-accepted',r=>{
      if(sources.length){r.sources=sources;r.sourceChecks=sourceChecks;}
      r.acceptedBy=actor.id;r.execution='working';r.documentBase=base;delete r.blocked;});
      for(const e of this.store.effects(id))if(e.operation==='notify-chief'&&e.state!=='done')this.store.effectState(e.id,'done');return r;}).immediate();
  }
  async source(id:string,actor:Executor,args:{file?:string;prefix?:string;after?:string;offset?:number;proposed?:boolean;previous?:boolean;diff?:boolean}){
    this.actor(actor);const row=this.row(id);check(row.documentBase,'INTAKE_NOT_READY',409);
    check(!args.diff||!args.previous,'INVALID_ARGUMENT');
    check(!(args.previous||args.diff)||(!args.proposed&&args.file&&row.rework?.current===row.changes?.sha&&row.rework&&row.rework.revision===row.revision&&row.rework.files.includes(args.file)),'NO_PREVIOUS_CHANGESET',409);
    const sha=args.previous?row.rework!.previous:args.proposed?(check(row.changes,'NO_CHANGESET',409),row.changes.sha):row.documentBase;
    const result=args.diff?await this.documents.git.diff(this.binding,row.rework!.previous,row.rework!.current,args.file!):args.file?await this.documents.git.read(this.binding,sha,args.file):await this.documents.git.entries(this.binding,sha,args.prefix,args.after);
    this.actor(actor);check(this.row(id).sequence===row.sequence,'REVISION_CONFLICT',409);
    if(!Buffer.isBuffer(result))return result;
    const offset=args.offset??0;check(Number.isSafeInteger(offset)&&offset>=0&&offset<=result.length,'INVALID_CURSOR');
    check(offset===result.length||(result[offset]&0xc0)!==0x80,'INVALID_CURSOR');
    let end=Math.min(offset+16000,result.length);while(end<result.length&&(result[end]&0xc0)===0x80)end--;
    const chunk=result.subarray(offset,end);
    return {path:args.file,...(args.diff?{sha:row.rework!.current,previous:row.rework!.previous}:{sha}),bytes:result.length,sha256:fingerprint(result.toString('utf8')),offset,content:chunk.toString('utf8'),base64:chunk.toString('base64'),next:end<result.length?end:null};
  }
  upload(id:string,sequence:number,actor:Executor,args:{digest:string;bytes:number;offset:number;base64:string}){
    this.actor(actor);check(actor.role==='writer'||actor.role==='chief','FORBIDDEN',403);const row=this.row(id);this.current(row);
    check(row.sequence===sequence&&row.execution==='working'&&row.documentBase,'NOT_WORKING',409);
    return this.blobs.upload(id,row.revision,row.attempt,args.digest,args.bytes,args.offset,args.base64);
  }
  async writeDocument(id:string,sequence:number,actor:Executor,args:{file:string;key:string;offset:number;content:string;final:boolean}){
    this.actor(actor);check(actor.role==='writer'||actor.role==='chief','FORBIDDEN',403);const row=this.row(id);this.current(row);
    check(row.sequence===sequence&&row.execution==='working'&&row.documentBase,'NOT_WORKING',409);
    const policy=documentation(this.binding);documentAllowed(policy,args.file);
    const result=this.blobs.writeText(id,row.revision,row.attempt,args.file,args.key,args.offset,args.content,args.final,policy.maxFileBytes);
    if(!result.complete)return result;
    const before=await this.documents.git.previous(this.binding,row.documentBase,args.file);this.actor(actor);check(this.row(id).sequence===sequence,'REVISION_CONFLICT',409);
    return {...result,entry:{path:args.file,operation:before===null?'create':'update',before,after:result.digest!,bytes:result.bytes!}};
  }
  private async publicationReady(row:RequestRow){
    if(row.changes?.files.some(f=>f.path===REGISTRY)){
      check(this.validators?.config(row)?.backlinks,'WIKI_BACKLINKS_DISABLED',409);
      const target=await this.publisher.inspect(this.binding,this.instance);
      check(target.wikiBacklinks===true&&target.head===row.changes.base,'WIKI_TARGET_NOT_READY',409);
    }
  }
  async restage(id:string,sequence:number,actor:Executor,sha:string,reason:string){
    this.actor(actor);check(actor.role==='chief'||actor.role==='writer','FORBIDDEN',403);
    const row=this.row(id);this.current(row);
    check(row.execution==='working'&&!row.changes&&!row.pr&&row.documentBase&&row.sequence===sequence,'NOT_WORKING',409);
    const old=this.store.db.prepare("SELECT payload FROM events WHERE request_id=? AND kind='revised-document-proof' ORDER BY seq DESC LIMIT 1").get(id) as {payload:string}|undefined;
    check(old,'NO_PREVIOUS_CHANGESET',409);
    const proof=JSON.parse(old.payload);
    check(proof.policyHash===row.policyHash&&proof.revision===row.revision&&proof.attempt+1===row.attempt&&proof.changes?.base===row.documentBase&&proof.changes.sha===sha,'NO_PREVIOUS_CHANGESET',409);
    const entries=verifiedChanges(this.binding,proof.changes).files.filter(f=>f.path!==REGISTRY);
    for(const entry of entries){
      const bytes=await this.documents.git.read(this.binding,sha,entry.path);
      check(bytes.length===entry.bytes&&fingerprint(bytes.toString('utf8'))===entry.after,'DOCUMENT_BLOB_MISMATCH',409);
      for(let offset=0;offset<bytes.length||offset===0;offset+=CHANGE_LIMITS.chunkBytes){
        this.upload(id,sequence,actor,{digest:entry.after,bytes:entry.bytes,offset,base64:bytes.subarray(offset,offset+CHANGE_LIMITS.chunkBytes).toString('base64')});
      }
    }
    return this.stageChanges(id,sequence,actor,entries,reason);
  }
  async stageChanges(id:string,sequence:number,actor:Executor,input:ChangedFile[],reason?:string){
    this.actor(actor);check(actor.role==='writer'||actor.role==='chief','FORBIDDEN',403);const row=this.mutableRow(id);
    check(row.documentBase&&row.acceptedBy&&(!row.pr||row.pr.state==='closed')&&!row.publication&&['working','uncertain'].includes(row.execution),'NOT_WORKING',409);const files=changeFiles(this.binding,input);
    // Validate all local prerequisites before reserving an external effect. Rework
    // may reuse bytes from this request's immutable prior Git change sets, never its approvals.
    const contents=new Map<string,Buffer>();
    const history=this.store.db.prepare("SELECT payload FROM events WHERE request_id=? AND kind IN ('changeset-proof','changeset-superseded-proof','rejected-document-proof') ORDER BY rowid DESC").all(id) as {payload:string}[];
    for(const file of files){
      let bytes:Buffer|undefined;
      try{bytes=this.blobs.read(id,row.revision,row.attempt,file.after);}catch(error){if(!(error instanceof RequestError)||error.code!=='DOCUMENT_CONTENT_REQUIRED')throw error;}
      if(!bytes)for(const event of history){const proof=JSON.parse(event.payload);
        if(proof.revision!==row.revision||proof.policyHash!==row.policyHash||!proof.changes)continue;
        const changes=verifiedChanges(this.binding,proof.changes);
        if(changes.files.some(f=>f.path===file.path&&f.after===file.after&&f.bytes===file.bytes)){bytes=await this.documents.git.read(this.binding,changes.sha,file.path);break;}
      }
      check(bytes,'DOCUMENT_CONTENT_REQUIRED',409);check(bytes.length===file.bytes&&fingerprint(bytes.toString('utf8'))===file.after,'DOCUMENT_BLOB_MISMATCH',409);contents.set(file.after,bytes);
    }
    const maintain=this.validators?.config(row)?.backlinks;
    let staged=files;
    if(maintain){
      const original=await this.documents.git.run(['show',row.documentBase+':'+REGISTRY]);
      const updated=backlinks(original,new Map(files.map(f=>[f.path,contents.get(f.after)!])));
      if(!updated.equals(original)){
        const after=fingerprint(updated.toString('utf8'));
        contents.set(after,updated);
        staged=changeFiles(this.binding,[...files,{path:REGISTRY,operation:'update',before:fingerprint(original.toString('utf8')),after,bytes:updated.length}],true);
      }
    }
    const previous=row.changes??(row.pr?.state==='closed'?history.map(e=>JSON.parse(e.payload)).find(p=>p.revision===row.revision&&p.policyHash===row.policyHash&&p.changes?.sha===row.pr?.sha)?.changes:undefined);
    const legacy=this.store.effects(id).some(e=>e.operation==='document-stage'&&e.state!=='done'&&!Object.hasOwn(JSON.parse(e.payload),'reason'));
    if(previous&&!legacy)check(reason,'REWORK_REASON_REQUIRED',409);
    const note=reason===undefined?{}:{reason:text(reason,400)};
    await this.prepare(row,actor);const branch=await this.documents.branch(this.binding),reservation=this.reservation(id,sequence,'document-stage',{files,...note,...(maintain?{derived:changeDigest(row.documentBase,staged)}:{})},actor);
    try{
      const changes=await withRequestEffect(this.binding,()=>this.effectActor(id,reservation.row.sequence,actor),()=>this.documents.git.stage(this.binding,id,row.attempt,row.documentBase!,
        branch,staged,digest=>contents.get(digest)!,actor.id,row.changes));
      const rework:RequestRow['rework']=previous?{
        previous:previous.sha,current:changes.sha,actor:actor.id,role:actor.role,reason:note.reason??'Legacy intent',
        repeat:['writing','analysis','editing'],next:(row.delegates??[]).filter(d=>d.role==='writer'&&d.revision===row.revision&&d.policyHash===row.policyHash).map(d=>d.id),
        revision:row.revision,files:[...new Set<string>([...previous.files,...files].map(f=>f.path))]
      }:undefined;
      return this.finishStage(id,reservation.row.sequence,reservation.effect,changes,rework);
    }catch(error){return this.fail(id,reservation.effect,error);}
  }
  private finishStage(id:string,sequence:number,effect:string,changes:NonNullable<RequestRow['changes']>,rework?:RequestRow['rework']){
    return this.store.db.transaction(()=>{const old=this.row(id);if(old.changes)this.store.event(id,'changeset-superseded-proof',this.proof(old));
      if(rework)this.store.event(id,'rework',rework);
      this.store.event(id,'changeset-proof',{revision:old.revision,attempt:old.attempt,policyHash:old.policyHash,changes});
      const r=this.store.update(id,sequence,'changeset-staged',r=>{r.rework=rework;r.changes=changes;r.artifact={sha:changes.sha,path:'changeset:'+changes.digest,digest:changes.digest};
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
    if(stage!=='writing')await this.validators?.evaluate(row,actor.id,stage);
    this.actor(actor);
    return this.store.db.transaction(()=>{const proof:RequestRow['approvals'][number]={stage,actor:actor.id,revision:row.revision,policyHash:row.policyHash,sha:row.changes!.sha,evidence};
      const result=this.store.update(id,sequence,'document-attested',r=>{r.approvals=r.approvals.filter(a=>a.stage!==stage||a.actor!==actor.id);r.approvals.push(proof);});this.store.event(id,'document-review-proof',proof);return result;}).immediate();
  }
  override async finalPr(id:string,sequence:number,actor:Executor){
    this.actor(actor,'editor');const row=this.mutableRow(id);this.reviewedDocuments(row);check(!row.pr&&!row.publication,'NO_CHANGESET',409);await this.prepare(row,actor);
    check(row.approvals.some(a=>a.stage==='editing'&&a.actor===actor.id&&a.sha===row.changes!.sha&&a.revision===row.revision&&a.policyHash===row.policyHash),'EDITOR_ATTESTATION_REQUIRED',409);
    await this.publicationReady(row);
    await this.validators?.evaluate(row,actor.id,'pr');
    this.actor(actor);
    const saved=this.reservation(id,sequence,'document-pr',{sha:row.changes!.sha},actor);
    try{const pr=await withRequestEffect(this.binding,()=>this.effectActor(id,saved.row.sequence,actor,'editor'),()=>this.documents.openBy(this.binding,actor.id,row.changes!.sha,id+'/attempt/'+row.attempt,saved.fresh));
      return this.store.db.transaction(()=>{const r=this.store.update(id,saved.row.sequence,'editor-pr-opened',r=>{r.pr=pr;r.execution='review';delete r.anomaly;delete r.blocked;});this.store.effectState(saved.effect,'done');return r;}).immediate();
    }catch(error){return this.fail(id,saved.effect,error);}
  }
  async approve(id:string,sequence:number,actor:Executor){
    this.actor(actor,'chief');const row=this.mutableRow(id);this.reviewedDocuments(row);check(row.pr?.state==='open','NO_OPEN_PR',409);await this.prepare(row,actor);
    await this.publicationReady(row);
    await this.validators?.evaluate(row,actor.id,'pr');
    this.actor(actor);
    const saved=this.reservation(id,sequence,'document-approve',{sha:row.changes!.sha,pr:row.pr.id},actor);
    try{const review=await withRequestEffect(this.binding,()=>this.effectActor(id,saved.row.sequence,actor,'chief'),()=>this.documents.approveBy(this.binding,row,actor.id,saved.fresh));
      return this.store.db.transaction(()=>{const r=this.store.update(id,saved.row.sequence,'chief-pr-approved',r=>{r.chiefApproval={actor:actor.id,sha:r.changes!.sha,revision:r.revision,policyHash:r.policyHash,review};r.execution='review';delete r.anomaly;delete r.blocked;});this.store.effectState(saved.effect,'done');return r;}).immediate();
    }catch(error){return this.fail(id,saved.effect,error);}
  }
  override async merge(id:string,sequence:number,actor:Executor){
    this.actor(actor,'chief');const row=this.mutableRow(id);this.reviewedDocuments(row);check(row.chiefApproval&&row.pr?.state==='open','CHIEF_APPROVAL_REQUIRED',409);await this.prepare(row,actor);
    check(!this.store.audit(this.binding.id).some(i=>i.row.id!==id&&i.row.publication&&i.row.issue?.state!=='closed'),'PUBLISHER_PREVIOUS_DELIVERY_PENDING',409);
    await this.publicationReady(row);
    await this.validators?.evaluate(row,actor.id,'pr');
    this.actor(actor);
    const saved=this.reservation(id,sequence,'document-merge',{sha:row.changes!.sha,pr:row.pr.id},actor);
    try{const merge=await withRequestEffect(this.binding,()=>this.effectActor(id,saved.row.sequence,actor,'chief'),()=>this.documents.mergeBy(this.binding,row,actor.id,saved.fresh));
      return this.store.db.transaction(()=>{const r=this.store.update(id,saved.row.sequence,'merge-publication-enqueued',r=>{r.pr!.state='merged';r.pr!.merge=merge;r.publication={target:documentation(this.binding).target,merge,state:'pending'};
        r.execution='publishing';delete r.anomaly;delete r.blocked;});this.store.effectState(saved.effect,'done');this.store.enqueue(id,'publish',{revision:r.revision,attempt:r.attempt,merge});return r;}).immediate();
    }catch(error){
      if(error instanceof RequestError&&error.code==='PROVIDER_MERGE_NOT_READY'){
        this.store.db.transaction(()=>{const current=this.row(id);this.store.update(id,current.sequence,'provider-merge-deferred',r=>{r.execution='review';delete r.anomaly;});this.store.effectState(saved.effect,'prepared');}).immediate();throw error;
      }
      return this.fail(id,saved.effect,error);
    }
  }
  async publish(id:string,authorize:()=>void){
    const row=this.row(id),effects=this.store.effects(id).filter(e=>e.operation==='publish'&&e.state!=='done');
    check(effects.length===1&&row.publication&&row.pr?.state==='merged','PUBLICATION_NOT_READY',409);const effect=effects[0];
    authorize();await this.documents.assertOwner(this.binding,this.instance);await this.fresh(row);authorize();this.store.effectState(effect.id,'started');
    try{const receipt=await this.publisher.apply('publish',this.binding,this.instance,row,authorize);authorize();
      return this.store.db.transaction(()=>{const r=this.store.update(id,row.sequence,'target-publication-verified',r=>{r.publication!.receipt=receipt;r.publication!.state='verified';r.execution='publishing';delete r.publication!.error;delete r.blocked;});this.store.effectState(effect.id,'done');
        this.store.enqueue(id,'notify-chief',{authorization:r.authorization,action:'publication',revision:r.revision});return r;}).immediate();
    }catch(error){this.store.effectState(effect.id,'uncertain');const current=this.row(id);
      this.store.update(id,current.sequence,'target-publication-blocked',r=>{r.publication!.state='blocked';r.publication!.error=error instanceof RequestError?error.code:'PUBLISHER_UNAVAILABLE';});throw error;}
  }
  override async deliver(id:string,sequence:number,actor:Executor,evidence:Record<string,string>){
    this.actor(actor,'chief');const row=this.row(id);this.current(row);this.reviewedDocuments(row);
    check(row.acceptedBy===actor.id,'FORBIDDEN',403);check(row.sequence===sequence,'REVISION_CONFLICT',409);
    deliveryEvidence(evidence,row.criteria);
    check(row.publication?.state==='verified'&&row.pr?.state==='merged','PUBLICATION_NOT_VERIFIED',409);
    if(row.delivery)check(canonical(row.delivery.evidence)===canonical(evidence),'DELIVERY_ALREADY_ATTESTED',409);
    await this.prepare(row,actor);await this.verifiedPublication(row);this.actor(actor,'chief');
    check(this.row(id).sequence===sequence,'REVISION_CONFLICT',409);if(row.delivery)return row;
    return this.store.db.transaction(()=>{const result=this.store.update(id,sequence,'chief-delivery-attested',r=>{r.delivery={...r.artifact!,evidence,observedAt:this.now(),...(r.sourceChecks?{limitations:r.sourceChecks.status.flatMap((status,index)=>status==='available'?[]:[{index,status}])}:{})};delete r.blocked;});
      for(const effect of this.store.effects(id))if(effect.operation==='notify-chief'&&['publication','delivery-resume'].includes(JSON.parse(effect.payload).action))this.store.effectState(effect.id,'done');return result;}).immediate();
  }
  private async completedReplay(row:RequestRow,actor:Executor){
    this.reviewedDocuments(row);await this.documents.assertOwner(this.binding,this.instance);
    const observed=await this.trackerObservation(row);
    check(requestCompletion(row,this.binding,observed).state==='completed'&&this.store.db.prepare("SELECT seq FROM events WHERE request_id=? AND kind='completed-document-proof' LIMIT 1").get(row.id),'RECONCILIATION_REQUIRED',409);
    await this.verifiedPublication(row);this.actor(actor,'chief');
    check(this.row(row.id).sequence===row.sequence,'REVISION_CONFLICT',409);return row;
  }
  /** Operator-only intent, not an external requester operation. Never merges or publishes. */
  deliveryResumeRecorded(id:string,sequence:number,key:string){
    const row=this.row(id);check(/^[A-Za-z0-9_-]{1,100}$/.test(key)&&Number.isSafeInteger(sequence),'INVALID_RESUME_KEY');
    return this.store.commandRecorded('delivery-resume/'+this.instance+'/'+this.binding.id+'/'+id,key,
      {sequence,chief:this.binding.chief,revision:row.revision,receipt:row.publication?.receipt?.digest??null},id);
  }
  async resumeDelivery(id:string,sequence:number,actor:Executor,key:string){
    this.actor(actor,'chief');const row=this.row(id);check(row.acceptedBy===actor.id,'FORBIDDEN',403);
    check(/^[A-Za-z0-9_-]{1,100}$/.test(key),'INVALID_RESUME_KEY');
    const scope='delivery-resume/'+this.instance+'/'+this.binding.id+'/'+id;
    const command={sequence,chief:actor.id,revision:row.revision,receipt:row.publication?.receipt?.digest??null};
    const replay=this.store.commandReplay(scope,key,command,id);
    if(row.issue?.state==='closed'){check(replay,'TRACKER_NOT_OPEN',409);return {row:await this.completedReplay(row,actor),replay:true};}
    this.current(row);this.reviewedDocuments(row);
    check(row.execution==='publishing'&&row.publication?.state==='verified'&&row.publication.receipt&&row.pr?.state==='merged','DELIVERY_RESUME_NOT_READY',409);
    check(!this.store.effects(id).some(e=>e.state!=='done'&&e.operation!=='notify-chief'),'RECONCILIATION_REQUIRED',409);
    if(!replay)check(row.sequence===sequence,'REVISION_CONFLICT',409);
    await this.prepare(row,actor);await this.verifiedPublication(row);this.actor(actor,'chief');
    check(this.row(id).sequence===row.sequence,'REVISION_CONFLICT',409);
    if(replay)return {row,replay:true};
    return this.store.db.transaction(()=>{
      const saved=this.store.amend(scope,key,command,id,sequence,()=>{},'delivery-resume-requested');
      if(!saved.replay)this.store.enqueue(id,'notify-chief',{authorization:row.authorization,action:'delivery-resume',revision:row.revision,key});
      return saved;
    }).immediate();
  }
  override async complete(id:string,sequence:number,actor:Executor){
    this.actor(actor,'chief');const initial=this.row(id);
    if(initial.issue?.state==='closed'){check(initial.sequence===sequence,'REVISION_CONFLICT',409);return this.completedReplay(initial,actor);}
    const row=this.mutableRow(id);this.reviewedDocuments(row);check(row.delivery&&row.publication?.state==='verified'&&row.pr?.state==='merged','DELIVERY_NOT_ATTESTED',409);
    await this.documents.assertOwner(this.binding,this.instance);await this.verifiedPublication(row);this.actor(actor,'chief');
    const saved=this.reservation(id,sequence,'document-close',{issue:row.issue!.number},actor);
    try{const current=await this.documents.issue(this.binding,row.issue!.number);check(current.issueId===row.issue!.issueId&&current.contentHash===row.issue!.contentHash,'TRACKER_BINDING_MISMATCH',409);
      const issue=await withRequestEffect(this.binding,()=>this.effectActor(id,saved.row.sequence,actor,'chief'),async()=>{
        await this.documents.recordNote(this.binding,row.issue!.number,saved.effect,'Verified delivery for request '+row.id+' revision '+row.revision+'\nPolicy '+row.policyHash+'\nTarget receipt '+row.publication!.receipt!.digest+'\nMerge '+row.publication!.merge+'\n'+
          Object.entries(row.delivery!.evidence).map(([criterion,evidence])=>criterion+': '+evidence).join('\n'),saved.fresh,'delivery');
        return this.documents.closeBy(this.binding,row,actor.id);
      });
      this.actor(actor,'chief');check(issue.state==='closed','CLOSE_NOT_VERIFIED',409);
      const result=this.store.db.transaction(()=>{this.store.event(id,'completed-document-proof',{...this.proof(row),delivery:row.delivery,publication:row.publication});
        const r=this.store.update(id,saved.row.sequence,'tracker-closed-with-target-evidence',r=>{r.issue=issue;r.execution='stopped';delete r.anomaly;delete r.blocked;});this.store.effectState(saved.effect,'done');
        for(const e of this.store.effects(id))if(e.operation==='notify-chief'&&e.state==='prepared')this.store.effectState(e.id,'done');return r;}).immediate();this.releaseTransit(id);return result;
    }catch(error){return this.fail(id,saved.effect,error);}
  }
  override async reject(id:string,sequence:number,actor:Executor){
    this.actor(actor,'chief');const row=this.mutableRow(id);check(row.pr?.state==='open'&&!row.publication,'NO_OPEN_PR',409);await this.prepare(row,actor);
    const saved=this.reservation(id,sequence,'document-reject',{sha:row.pr.sha,pr:row.pr.id},actor);
    try{await withRequestEffect(this.binding,()=>this.effectActor(id,saved.row.sequence,actor,'chief'),()=>this.documents.closePr(this.binding,row.pr!.id,row.pr!.sha));
      const result=this.store.db.transaction(()=>{this.store.event(id,'rejected-document-proof',this.proof(row));const r=this.store.update(id,saved.row.sequence,'changeset-rejected',r=>{r.pr!.state='closed';r.attempt++;r.execution='working';r.approvals=[];
        delete r.artifact;delete r.changes;delete r.chiefApproval;delete r.publication;delete r.anomaly;delete r.blocked;});this.store.effectState(saved.effect,'done');return r;}).immediate();this.releaseTransit(id);return result;
    }catch(error){return this.fail(id,saved.effect,error);}
  }
  override async revise(id:string,sequence:number,actor:Executor){
    this.actor(actor,'chief');const row=this.mutableRow(id,'CLARIFICATION_REQUIRES_REVIEW');
    check(!row.publication&&row.acceptedBy===actor.id&&row.policyHash===policyHash(this.binding.policy),'MERGED_REQUEST_IMMUTABLE',409);
    check(row.anomaly==='CLARIFICATION_REQUIRES_REVIEW'||this.store.effects(id).some(e=>e.operation==='document-revise'&&e.state!=='done'),'REVISION_NOT_READY',409);
    check(this.store.effects(id).filter(e=>e.operation==='clarify').every(e=>e.state==='done'),'CLARIFICATIONS_NOT_REGISTERED',409);await this.prepare(row,actor);
    const reset=(r:RequestRow)=>{delete r.rework;r.execution='working';r.attempt++;r.approvals=[];delete r.changes;delete r.chiefApproval;delete r.artifact;delete r.pr;delete r.delivery;delete r.anomaly;delete r.blocked;};
    const finish=(sequence:number,effect?:string)=>{const result=this.store.db.transaction(()=>{this.store.event(id,'revised-document-proof',this.proof(row));const r=this.store.update(id,sequence,'document-revision-reset',reset);
      if(effect)this.store.effectState(effect,'done');for(const e of this.store.effects(id))if(e.operation==='notify-chief'&&e.state!=='done')this.store.effectState(e.id,'done');return r;}).immediate();this.releaseTransit(id);return result;};
    if(row.pr?.state!=='open')return finish(sequence);
    const saved=this.reservation(id,sequence,'document-revise',{sha:row.pr.sha,pr:row.pr.id},actor,'CLARIFICATION_REQUIRES_REVIEW');
    try{await withRequestEffect(this.binding,()=>this.effectActor(id,saved.row.sequence,actor,'chief'),()=>this.documents.closePr(this.binding,row.pr!.id,row.pr!.sha));return finish(saved.row.sequence,saved.effect);
    }catch(error){return this.fail(id,saved.effect,error);}
  }
  async refreshBase(id:string,sequence:number,actor:Executor){
    this.actor(actor,'chief');const row=this.row(id);this.current(row);check(row.execution==='working'&&(!row.pr||row.pr.state==='closed')&&!row.publication,'NOT_WORKING',409);
    await this.prepare(row,actor);const base=await this.documents.head(this.binding),target=await this.publisher.inspect(this.binding,this.instance);check(base===target.head,'TARGET_NOT_CURRENT',409);this.actor(actor,'chief');
    const checked=await this.checkSources(row.sources??[],base,actor);
    check(!row.sources?.some((s,i)=>s.required&&checked.status[i]!=='available'),'REQUIRED_SOURCE_UNAVAILABLE',409);
    const result=this.store.db.transaction(()=>{this.store.event(id,'base-refreshed-document-proof',{...this.proof(row),newBase:base});
      return this.store.update(id,sequence,'document-base-refreshed',r=>{delete r.rework;if(r.sources)r.sourceChecks=checked;r.documentBase=base;r.attempt++;r.approvals=[];delete r.changes;delete r.artifact;delete r.pr;delete r.chiefApproval;delete r.delivery;});}).immediate();
    this.releaseTransit(id);return result;
  }
  async recover(id:string,resolve:(id:string,row:RequestRow)=>Executor){
    const row=this.row(id),pending=this.store.effects(id).filter(e=>e.operation.startsWith('document-')&&e.state!=='done');
    if(!pending.length)return row;check(pending.length===1,'RECONCILIATION_REQUIRED',409);
    const effect=pending[0],args=JSON.parse(effect.payload);check(args.revision===row.revision&&args.attempt===row.attempt,'RECONCILIATION_REQUIRED',409);
    const actor=resolve(args.actor,row);check(actor.role===args.role,'FORBIDDEN',403);
    switch(effect.operation){
      case 'document-stage':return this.stageChanges(id,row.sequence,actor,args.files,args.reason);
      case 'document-pr':return this.finalPr(id,row.sequence,actor);
      case 'document-approve':return this.approve(id,row.sequence,actor);
      case 'document-merge':return this.merge(id,row.sequence,actor);
      case 'document-close':return this.complete(id,row.sequence,actor);
      case 'document-reject':return this.reject(id,row.sequence,actor);
      case 'document-revise':return this.revise(id,row.sequence,actor);
      default:throw new RequestError('RECONCILIATION_REQUIRED',409);
    }
  }
}
