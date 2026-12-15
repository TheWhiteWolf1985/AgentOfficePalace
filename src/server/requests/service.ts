import { progress } from './progress.js';
import { randomUUID } from 'node:crypto';
import { CONTRACT, CLOSED_GATES, LIMITS, sourceSpecs, successCriteria, check, fields, object, text, type Gates, type OfficeBinding, type Operation, type Policy, type Principal, type Provider, type RequestRow } from './contract.js';
import { approvedPolicy, policyHash } from './policy.js';
import { RequestAuthority, RequestLimits, canonical } from './security.js';
import { RequestStore } from './store.js';
import { RequestWorkflow } from './workflow.js';
import { COMPLETION_CONTRACT, observeRequestTracker, requestCompletion } from './completion.js';
import { SOURCE_REGISTRY } from './changes.js';

export interface Caller { token: string; instance: string; contract: string; signal?: AbortSignal }
export class OfficeRequests {
  private limits = new RequestLimits();
  private active=new Set<Promise<unknown>>();
  private stopped=false;
  private failure?:string;
  healthy(){return !this.stopped&&!this.failure;}
  failClosed(){this.failure='PERSISTENCE_UNAVAILABLE';}
  constructor(readonly instance: string, private authority: RequestAuthority, private bindings: OfficeBinding[],
    private provider: Provider, private store?: RequestStore, private gates: Gates = CLOSED_GATES, private now = Date.now,
    private software: {version:string;commit:string|null} = {version:'development-unqualified',commit:null},
    private workflowFactory?:(binding:OfficeBinding)=>RequestWorkflow,
    private historicalPolicy?:(office:string,hash:string)=>Policy|undefined) {
    check(new Set(bindings.map(b=>b.id)).size===bindings.length,'DUPLICATE_OFFICE');
    for(const b of bindings){
      check(/^[a-z0-9][a-z0-9_-]{0,99}$/.test(b.id),'INVALID_OFFICE');text(b.name,100);text(b.chief,100);
      check(b.owner && b.owner.instance===instance && Number.isSafeInteger(b.owner.generation)&&b.owner.generation>0,'OWNER_UNVERIFIED',409);
    }
    check(new Set(bindings.map(b=>b.server+'/'+b.repositoryId)).size===bindings.length,'DUPLICATE_TRACKER_BINDING');
  }
  private binding(id: unknown, p: Principal, action: 'discover'|'read'|'submit'|'clarify') {
    const b=this.bindings.find(b=>b.id===id);check(b,'NOT_FOUND',404);this.authority.allow(p,b.id,action);return b;
  }
  /** Per-viewer projection. No tracker refresh, prompt, evidence or queue mutation. */
  board(office:string,account:string|undefined,admin:boolean) {
    const b=this.bindings.find(b=>b.id===office);
    if(!b||!this.healthy()||!this.store)return [];
    let viewer:Principal|undefined;
    try{if(account)viewer=this.authority.browser(account);}catch{/* No requester projection. */}
    if(!admin&&!viewer)return [];
    return this.store.recent(office).flatMap(r=>{
      let own=false;
      if(viewer)try{this.authority.allow(viewer,office,'read',r);own=true;}catch{/* Restricted. */}
      if(!admin&&!own)return [];
      const p=progress(this.store!,b,r);
      return [{number:r.issue?.number,revision:r.revision,sequence:r.sequence,...p,
        ...(own?{title:r.title}:{}),phase:r.policyHash===policyHash(b.policy)?p.phase:'blocked'}];
    });
  }
  private mutable() { check(!this.stopped&&!this.failure&&this.store && Object.values(this.gates).every(v=>v===true),'MUTATIONS_DISABLED',409); }
  private completionBinding(b:OfficeBinding,row:RequestRow):OfficeBinding {
    if(row.policyHash===policyHash(b.policy)||row.issue?.state!=='closed'||row.execution!=='stopped'||
      !row.delivery||row.publication?.state!=='verified')return b;
    const policy=this.historicalPolicy?.(b.id,row.policyHash);
    if(!policy||policy.publication!=='verified-git-target'||policyHash(policy)!==row.policyHash)return b;
    const matches=this.store?.db.prepare("SELECT payload FROM events WHERE request_id=? AND kind='completed-document-proof' LIMIT 2")
      .all(row.id) as {payload:string}[]|undefined;
    if(matches?.length!==1)return b;
    const evidence=JSON.parse(matches[0].payload);
    const exact={revision:row.revision,attempt:row.attempt,policyHash:row.policyHash,criteria:row.criteria,changes:row.changes,
      approvals:row.approvals,pr:row.pr,chiefApproval:row.chiefApproval,delivery:row.delivery,publication:row.publication};
    return canonical(evidence)===canonical(exact)?{...b,policy}:b;
  }
  async stop(){this.stopped=true;await Promise.allSettled([...this.active]);}
  async browser(operation:Operation,input:unknown,account:string,sessionActive:()=>boolean) {
    const auth=()=>{check(!this.stopped,'STOPPING',503);check(sessionActive(),'UNAUTHORIZED',401);return this.authority.browser(account);},p=auth(),release=this.limits.enter(p);
    const promise=this.run(operation,object(input),p,auth);this.active.add(promise);
    try{return await promise;}finally{release();this.active.delete(promise);}
  }
  async call(operation: Operation, input: unknown, caller: Caller): Promise<unknown> {
    const auth=()=>{check(!this.stopped,'STOPPING',503);check(!caller.signal?.aborted,'REQUEST_ABORTED',409);return this.authority.authenticate(caller.token,caller.instance,caller.contract);};
    const principal=auth(), release=this.limits.enter(principal);
    const promise=this.run(operation,object(input),principal,auth);this.active.add(promise);
    try { return await promise; } finally { release();this.active.delete(promise); }
  }
  private async run(op: Operation, a: Record<string,unknown>, p: Principal, auth:()=>Principal) {
    if(op==='identity') {
      fields(a,[]);check(p.grant.actions.includes('discover'),'NOT_FOUND',404);
      const legacy=this.bindings.every(b=>b.policy.publication==='tracker-default-branch');
      return {instance:this.instance,contract:CONTRACT,software:this.software,runtimeFailure:this.failure??null,capabilities:{read:true,mutations:!this.failure&&!!this.store&&Object.values(this.gates).every(v=>v===true)},
        profiles:[...new Set(this.bindings.map(b=>b.policy.publication==='verified-git-target'?'tracker-documentation-v2':'tracker-documentation-v1'))],providers:['forgejo'],nativeRequests:false,allowedActions:p.grant.actions,
        artifact:legacy?{format:'markdown',path:'documents/<request-id>.md',maxBytes:LIMITS.maxText}:{format:'per-office-policy',details:'artifactsByProfile',fileRetrieval:'office_delivery file/offset'},recoveryInventoryLimit:100,
        artifactsByProfile:{'tracker-documentation-v1':{format:'single-markdown',maxBytes:LIMITS.maxText},'tracker-documentation-v2':{format:'markdown-change-set',operations:['create','update'],limitsSource:'approved office policy',publication:'verified-git-target'}},
        limits:LIMITS,unmetGates:Object.entries(this.gates).filter(([,v])=>!v).map(([k])=>k)};
    }
    if(op==='offices') {
      fields(a,['after']);check(p.grant.actions.includes('discover'),'NOT_FOUND',404);
      const after=a.after===undefined?'':text(a.after,100);
      const all=this.bindings.filter(b=>p.grant.offices.includes(b.id)&&b.id>after).sort((a,b)=>a.id.localeCompare(b.id));
      return {offices:all.slice(0,LIMITS.pageSize).map(b=>({id:b.id,name:b.name,policy:approvedPolicy(b).hash})),
        next:all.length>LIMITS.pageSize?all[LIMITS.pageSize-1].id:null};
    }
    if(op==='policy') {
      fields(a,['office']);const b=this.binding(a.office,p,'read');return {office:b.id,policy:approvedPolicy(b),completionContract:COMPLETION_CONTRACT};
    }
    if(op==='status'||op==='delivery') {
      fields(a,['office','request',...(op==='delivery'?['file','offset']:[])]);const b=this.binding(a.office,p,'read');let r=this.store?.get(text(a.request,100));
      check(r,'NOT_FOUND',404);this.authority.allow(p,b.id,'read',r);
      if(op==='delivery'&&a.file!==undefined){
        check(this.workflowFactory,'DELIVERY_CONTENT_UNAVAILABLE',409);const file=text(a.file,512),offset=a.offset??0;
        check(Number.isSafeInteger(offset)&&Number(offset)>=0,'INVALID_CURSOR');
        const content=await this.workflowFactory(b).deliveredFile(r,file,Number(offset));
        const current=auth(),latest=this.store!.get(r.id);check(latest&&latest.sequence===r.sequence,'REVISION_CONFLICT',409);this.authority.allow(current,b.id,'read',latest);
        return {request:r.id,revision:r.revision,file:content};
      }
      check(a.offset===undefined,'INVALID_CURSOR');
      const observation=await observeRequestTracker(this.provider,b,r),{facts,freshness}=observation;
      const current=auth(),latest=this.store?.get(r.id);check(latest,'NOT_FOUND',404);this.authority.allow(current,b.id,'read',latest);r=latest;
      let anomaly=freshness==='unavailable'?'TRACKER_UNAVAILABLE':r.anomaly;
      if(facts?.state==='closed'&&!r.delivery)anomaly='CLOSED_WITHOUT_ATTESTED_DELIVERY';
      if(r.issue?.contentHash&&facts?.contentHash!==r.issue.contentHash)anomaly='TRACKER_CONTENT_CHANGED';
      const completionBinding=this.completionBinding(b,r);
      if(r.policyHash!==policyHash(completionBinding.policy))anomaly='POLICY_REVISION_CHANGED';
      const completion=requestCompletion(r,completionBinding,observation,this.failure);
      return {request:r.id,office:b.id,revision:r.revision,sequence:r.sequence,receipt:{receivedAt:r.receivedAt},
        intake:r.acceptedBy?'taken':'awaiting',tracker:facts?{issueId:facts.issueId,number:facts.number,state:facts.state,observedAt:facts.observedAt,freshness}:null,
        sourceChecks:r.sourceChecks?{base:r.sourceChecks.base,results:r.sourceChecks.status.map((status,index)=>({index,status,required:r.sources?.[index]?.required}))}:null,
        validation:this.store!.validationSummary(r),rework:r.rework??null,technical:r.blocked?.code.startsWith('DOCUMENT_REGISTRY_')?'blocked':r.execution,progress:progress(this.store!,b,r,completion.state==='completed'),completion,conformity:anomaly||r.blocked||this.failure||completion.state==='uncertain'?'uncertain':r.delivery?'attested-as-of':'not-attested',anomaly:anomaly??null,blocked:r.blocked??null,runtimeFailure:this.failure??null,
        publication:r.publication?{target:r.publication.target,state:r.publication.state,merge:r.publication.merge,error:r.publication.error??null}:null,
        delivery:op==='delivery'&&r.delivery?{...r.delivery,...(r.changes?{changes:r.changes,publication:r.publication,
          metadataOnlyFiles:r.changes.files.filter(f=>f.path===SOURCE_REGISTRY).map(f=>f.path)}:{})}:null};
    }
    if(op==='submit'||op==='link') {
      fields(a,['office','title','criteria','sources','key','policyHash',...(op==='link'?['issue']:[])]);
      const b=this.binding(a.office,p,'submit');approvedPolicy(b);this.mutable();
      check(a.policyHash===policyHash(b.policy),'POLICY_REVISION_CONFLICT',409);
      const title=text(a.title,200),criteria=successCriteria(a.criteria),key=text(a.key,100);
      check(new Set(criteria).size===criteria.length,'DUPLICATE_CRITERION');
      check(/^[A-Za-z0-9._:-]{1,100}$/.test(key),'INVALID_KEY');
      if(op==='link')check(Number.isSafeInteger(a.issue)&&p.grant.linkableIssues?.[b.id]?.includes(a.issue as number),'NOT_FOUND',404);
      const sources=a.sources===undefined?undefined:sourceSpecs(a.sources);
      check(!sources||b.policy.documentation,'DOCUMENTATION_PROFILE_REQUIRED',409);
      const row:RequestRow={...(sources?{sources}:{}),id:randomUUID(),office:b.id,requester:p.subject,assigned:[],revision:1,sequence:1,title,criteria,
        policyHash:policyHash(b.policy),receivedAt:this.now(),execution:'received',attempt:1,approvals:[],clarifications:[],authorization:p.id,
        ...(op==='link'?{linkedIssue:a.issue as number}:{})};
      const command={...(sources?{sources}:{}),op,office:b.id,title,criteria,policyHash:row.policyHash,...(op==='link'?{issue:a.issue}:{})};
      const result=this.store!.receive(canonical([this.instance,b.id,p.subject,op]),key,command,row,'register');
      // Registration is an independently recoverable command, never acknowledgement by the chief.
      return {request:result.row.id,receipt:'received',replay:result.replay,intake:'not-yet-taken',registration:'pending'};
    }
    if(op==='clarify') {
      fields(a,['office','request','text','sequence','key']);const b=this.binding(a.office,p,'clarify');this.mutable();
      const r=this.store!.get(text(a.request,100));check(r,'NOT_FOUND',404);this.authority.allow(p,b.id,'clarify',r);
      const note=text(a.text),key=text(a.key,100);check(Number.isSafeInteger(a.sequence),'REVISION_REQUIRED');
      auth();const result=this.store!.amend(canonical([this.instance,b.id,p.subject,'clarify',r.id]),key,{note,sequence:a.sequence},r.id,a.sequence as number,
        row=>{
          check(!row.delivery&&!row.publication&&row.pr?.state!=='merged'&&row.clarifications.length<100,'CLARIFICATION_NOT_AVAILABLE',409);
          if(b.policy.documentation)this.store!.event(row.id,'clarification-invalidated-proofs',{revision:row.revision,attempt:row.attempt,policyHash:row.policyHash,changes:row.changes,approvals:row.approvals,pr:row.pr,chiefApproval:row.chiefApproval});
          row.clarifications.push({by:p.subject,text:note,at:this.now()});row.revision++;row.approvals=[];
          if(row.acceptedBy){row.execution='stopped';row.anomaly='CLARIFICATION_REQUIRES_REVIEW';}
          this.store!.enqueue(row.id,'clarify',{authorization:p.id,subject:p.subject,note,revision:row.revision});
          this.store!.enqueue(row.id,'notify-chief',{authorization:p.id,action:'clarify',revision:row.revision});
        });
      return {request:r.id,sequence:result.row.sequence,receipt:'clarification-recorded',replay:result.replay,scopeChanged:false};
    }
    throw new Error('OPERATION_UNSUPPORTED');
  }
  workflow(office: string) {
    this.mutable();const b=this.bindings.find(b=>b.id===office);check(b&&b.owner.instance===this.instance,'OWNER_UNVERIFIED',409);
    return this.workflowFactory?.(b)??new RequestWorkflow(this.store!,this.provider,b,this.instance,this.now);
  }
}
