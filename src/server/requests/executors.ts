import {sourceSpecs} from './contract.js';
import {declarationHelp} from './declarations.js';
import { chiefGuidance } from './chief-guidance.js';
import { check,fields,object,text,LIMITS,type OfficeBinding, type RequestRow } from './contract.js';
import type { RequestStore } from './store.js';
import { RequestWorkflow, type Executor } from './workflow.js';
import { approvedPolicy } from './policy.js';
import { COMPLETION_CONTRACT, requestCompletion, type TrackerObservation } from './completion.js';
import { DocumentWorkflow } from './document-workflow.js';
import type { ChangedFile } from './contract.js';
import { deliveryContract,deliveryEvidence,DELIVERY_EVIDENCE_CONTRACT } from './delivery-contract.js';

export interface ExecutionIdentity { id:string;office:string;role:Executor['role'];revoked?:boolean }
/** Identity comes from an authenticated hook, never arguments or the language model. */
export class RequestExecutors {
  private active=new Set<Promise<unknown>>();
  private perWorker=new Map<string,number>();
  private stopped=false;
  private requests=new Map<string,Promise<unknown>>();
  private serial<T>(id:string,work:()=>Promise<T>):Promise<T>{
    const operation=(this.requests.get(id)??Promise.resolve()).catch(()=>{}).then(work);
    this.requests.set(id,operation);
    return operation.finally(()=>{if(this.requests.get(id)===operation)this.requests.delete(id);});
  }
  /** The recovery pump shares the same per-request queue as authenticated executors. */
  recover<T>(id:string,work:()=>Promise<T>):Promise<T>{
    const operation=this.serial(id,async()=>{check(!this.stopped,'STOPPING',503);return work();});this.active.add(operation);
    return operation.finally(()=>this.active.delete(operation));
  }
  constructor(private store:RequestStore,private bindings:OfficeBinding[],private workflow:(office:string)=>RequestWorkflow,
    private identities:()=>ExecutionIdentity[],private currentWorker:(id:string,office:string)=>boolean,private requestAuthorization:(row:RequestRow)=>void=()=>{throw Error('REQUEST_SCOPE_UNAVAILABLE');}) {}
  private actor(worker:string,office:string):Executor {
    const resolve=()=>this.stopped?[]:this.identities().filter(a=>a.id===worker&&a.office===office&&!a.revoked&&this.currentWorker(worker,office));
    const rows=resolve();check(rows.length===1,'FORBIDDEN',403);const role=rows[0].role;
    return {id:worker,office,role,authorized:()=>{const current=resolve();return current.length===1&&current[0].role===role;}};
  }
  async call(worker:string,office:string,input:unknown) {
    check(!this.stopped,'STOPPING',503);this.actor(worker,office);const key=office+'/'+worker,count=this.perWorker.get(key)??0;
    check(count<LIMITS.concurrency&&this.active.size<LIMITS.executors*LIMITS.concurrency,'REQUEST_BUSY',429);this.perWorker.set(key,count+1);
    const id=input&&typeof input==='object'&&'request' in input&&typeof input.request==='string'?input.request:undefined;
    const promise=id?this.serial(id,()=>this.present(worker,office,input)):this.present(worker,office,input);this.active.add(promise);
    try{return await promise;}finally{this.active.delete(promise);const next=(this.perWorker.get(key)??1)-1;if(next)this.perWorker.set(key,next);else this.perWorker.delete(key);}
  }
  private async present(worker:string,office:string,input:unknown) {
      const value=await this.run(worker,office,input);
      if(value&&typeof value==='object'&&'office' in value&&'id' in value) {
        const row=value as RequestRow,{authorization,requester,assigned,delivery,clarifications,...rest}=row;
        const args=object(object(input).arguments??{}),after=typeof args.clarificationAfter==='number'?args.clarificationAfter:0;
        check(Number.isSafeInteger(after)&&after>=0,'INVALID_CURSOR');
        const binding=this.bindings.find(b=>b.id===office);check(binding,'NOT_FOUND',404);
        let observation:TrackerObservation={facts:row.issue,freshness:row.issue?'recorded':'unobserved'};
        const operation=object(input).operation;
        const workflow=this.workflow(office);
        if(operation==='read'||operation==='deliver'||operation==='complete'){
          const actor=this.actor(worker,office);observation=await workflow.trackerObservation(row);
          check(actor.authorized(),'FORBIDDEN',403);check(this.store.get(row.id)?.sequence===row.sequence,'REVISION_CONFLICT',409);
        }
        return {...rest,...(worker===binding.chief?{deliveryContract:deliveryContract(row)}:{}),
          ...(operation==='read'&&worker===binding.chief&&this.actor(worker,office).role==='chief'?
            {chiefGuidance:chiefGuidance(this.store,binding,row,observation,
              workflow instanceof DocumentWorkflow&&workflow.validatorRefreshReady(row))}:{}),
          ...(workflow instanceof DocumentWorkflow?{reworkDraft:workflow.reworkDraft(row)??null,
            ...(operation==='read'&&row.execution==='working'&&workflow.declarationChoices(row).length?
              {requestSource:{criteria:workflow.declarationChoices(row).map(c=>c.index),instructions:declarationHelp}}:{}),
            ...(binding.policy.documentation?.validation?{documentValidation:workflow.documentValidation(row)??null}:{})}:{}),
          clarifications:clarifications.slice(after,after+1),clarificationsNext:after+1<clarifications.length?after+1:null,
          delivery:delivery?{sha:delivery.sha,path:delivery.path,digest:delivery.digest,observedAt:delivery.observedAt}:undefined,
          completion:requestCompletion(row,binding,observation)};
      }
      return value;
  }
  async stop(){this.stopped=true;await Promise.allSettled([...this.active]);}
  recoveryActor(worker:string,office:string,row:RequestRow):Executor {
    const actor=this.actor(worker,office);return {...actor,authorized:()=>{try{this.requestAuthorization(row);return actor.authorized();}catch{return false;}}};
  }
  async peer(office:string,request:string,from:string,to:string,revision?:number,reading=false) {
    const source=this.actor(from,office),target=this.actor(to,office),row=this.store.get(request),binding=this.bindings.find(b=>b.id===office);
    check(row&&binding&&row.office===office&&row.acceptedBy===binding.chief&&(reading||!row.anomaly&&!row.delivery&&row.execution==='working'),'NOT_FOUND',404);
    const allowed=(a:Executor)=>a.id===binding.chief&&a.role==='chief'||row.delegates?.some(d=>d.id===a.id&&d.role===a.role&&d.revision===row.revision&&d.policyHash===row.policyHash);
    check(allowed(source)&&allowed(target)&&(revision===undefined||revision===row.revision),'NOT_FOUND',404);
    if(!reading)this.requestAuthorization(row);
    if(!reading)await this.workflow(office).assertOwner();check(source.authorized()&&target.authorized(),'FORBIDDEN',403);
    check(this.store.get(request)?.sequence===row.sequence,'REVISION_CONFLICT',409);if(!reading)this.requestAuthorization(row);
    return {officeRequest:request,revision:row.revision};
  }
  private async run(worker:string,office:string,input:unknown) {
    const a=object(input);fields(a,['operation','request','sequence','arguments']);
    let actor=this.actor(worker,office);const binding=this.bindings.find(b=>b.id===office);check(binding,'NOT_FOUND',404);
    if(a.operation==='policy'){fields(a,['operation']);const documents=binding.policy.publication==='verified-git-target';return {office,policy:approvedPolicy(binding),...(documents?{team:this.identities().filter(i=>i.office===office&&!i.revoked&&this.currentWorker(i.id,office)).map(({id,role})=>({id,role})),
      validation:'list_validators(request) lists checks and automatic source backlinks. run_validator(request,id,sha) checks the immutable proposed SHA. Never submit the derived registry or try to read it. On a registry error read the latest sequence and blocked.action. Retry the complete stage-changes on the same revision after correction; do not clarify just to retry. Its hash is included in the manifest and receipt. Review only the Markdown and individual findings. A failure requires a corrected proposal and fresh reviews.',
      coordination:'Use this office and its live policy only. Delegate the team by role and exact ID. Notify actual workers with tell_worker and wait for replies. Each reviewer must read and attest the same proposed SHA individually. Never substitute internal subagents or other repositories.'}:{}),operations:documents?{
      list:{arguments:{after:'optional request cursor'}},read:{arguments:{clarificationAfter:'optional cursor'}},take:{role:'chief',arguments:{sources:'Optional additional [{file,required}] for sources identified in the request. Read sourceChecks, stop on missing required sources and request integration. Report optional gaps at delivery.'}},delegate:{role:'chief',arguments:{worker:'Office worker ID'}},
      'source-list':{arguments:{prefix:'optional authorized path prefix',after:'optional path cursor'}},'source-read':{arguments:{file:'authorized Markdown path',offset:'UTF-8 byte cursor, default 0; follow returned next until null',rework:'true for a rejected draft before replacement; mutually exclusive with proposed, previous and diff',diff:'true to read paginated Git diff of rework.previous vs current for this file only',previous:'true for the previously staged version of a file in rework.files, compare to proposed=true',proposed:'boolean, false=accepted base; true=current proposed SHA'},result:'content is the literal Markdown chunk, at most 16000 bytes, never splits a Unicode character. Hash and bytes describe the whole file. No base64 decoding or shell is required.'},
      'write-document':{role:'writer or chief',arguments:{file:'authorized Markdown path',key:'stable draft key; choose a NEW key for revised text',offset:'0 for first chunk, then exact received byte cursor returned by Office',content:'literal UTF-8 Markdown chunk, <=16000 bytes; no base64 or client-side hash calculation',final:'true on final chunk'},result:'Office returns computed entry with path/operation/before/after/bytes when complete. Collect all entries then stage-changes. No shell or filesystem capability is needed.'},
      upload:{role:'writer or chief',purpose:'Binary transport for programmatic clients. Agents should use write-document with literal Markdown.',arguments:{digest:'full UTF-8 SHA256',bytes:'total file bytes <= configured maximum',offset:'byte offset',base64:'chunk <=24576 decoded bytes'}},
      'restage-previous':{role:'writer or chief after revise',arguments:{sha:'exact previous changeset SHA',reason:'why the same Markdown should be staged again'},result:'Creates a fresh proposal with regenerated server metadata. All reviews must be repeated.'},
      'stage-changes':{role:'writer or chief',arguments:{reason:'Required on replacement or after rejection. Summarize the correction in <=400 characters, no prompt or credentials.',files:'Markdown only; never supply fonti.json. Complete cumulative create/update manifest with path,operation,before SHA256 or null,after SHA256,bytes; all contents uploaded first'}},
      ...(binding.policy.documentation?.validation?{'check-proposal':{role:'chief/analyst/editor',arguments:{},result:'Return the matching persisted checker evidence if available; otherwise preview checks without granting any approval. The read operation exposes persisted documentValidation on the exact candidate.'}}:{}),
      attest:{role:'writer/analyst/editor',arguments:{evidence:'review of current immutable changes SHA'}},'final-pr':{role:'editor',arguments:{}},approve:{role:'chief',arguments:{}},
      reject:{role:'chief',arguments:{reason:'Why the PR must be closed and what the same issue must correct'}},revise:{role:'chief',arguments:{}},'refresh-base':{role:'chief',arguments:{}},merge:{role:'chief',arguments:{}},deliver:{role:'chief',arguments:{evidence:'every exact success criterion -> verified artifact/publication evidence'}},complete:{role:'chief',arguments:{}}
    }:{
      list:{arguments:{after:'optional request cursor'}},read:{arguments:{clarificationAfter:'optional nonnegative cursor',includeArtifact:'optional boolean; verified UTF-8 content at recorded SHA and digest'}},
      take:{role:'chief',arguments:{}},delegate:{role:'chief',arguments:{worker:'Office worker ID'}},
      stage:{role:'writer or chief',arguments:{file:'documents/<request ID>.md',content:'UTF-8 Markdown, at most 16000 bytes'}},
      attest:{role:'analyst or editor',arguments:{evidence:'Review findings for the exact artifact SHA and criteria'}},
      'final-pr':{role:'chief',arguments:{}},reject:{role:'chief',arguments:{}},revise:{role:'chief',arguments:{}},merge:{role:'chief',arguments:{}},
      deliver:{role:'chief',arguments:{evidence:'object mapping every exact success criterion to verified evidence'}},complete:{role:'chief',arguments:{}}
    },executors:this.identities().filter(p=>p.office===office&&!p.revoked&&this.currentWorker(p.id,office)).map(p=>({id:p.id,role:p.role})),
      mutationContract:'Read current request before each mutation; pass request and current sequence. Conflict requires re-read, never blind retry.',
      deliveryEvidenceContract:DELIVERY_EVIDENCE_CONTRACT,completionContract:COMPLETION_CONTRACT};}
    const chief=actor.role==='chief'&&binding.chief===worker;
    if(a.operation==='list') {
      fields(a,['operation','arguments']);const args=object(a.arguments??{});fields(args,['after']);
      const after=args.after===undefined?'':text(args.after,100),rows=chief?this.store.list(office,after):this.store.delegated(office,worker,actor.role,after);
      return {requests:rows.slice(0,50)
        .map(r=>({id:r.id,title:r.title,sequence:r.sequence,technical:r.execution,anomaly:r.anomaly??null,
          completion:requestCompletion(r,binding,{facts:r.issue,freshness:r.issue?'recorded':'unobserved'})})),next:rows.length>50?rows[49].id:null};
    }
    const id=text(a.request,100),row=this.store.get(id);check(row&&row.office===office,'NOT_FOUND',404);
    check(chief||row.delegates?.some(d=>d.id===worker&&d.role===actor.role&&d.revision===row.revision&&d.policyHash===row.policyHash),'NOT_FOUND',404);
    if(a.operation==='read'){
      const args=object(a.arguments??{});fields(args,['clarificationAfter','includeArtifact']);check(args.includeArtifact===undefined||typeof args.includeArtifact==='boolean','INVALID_ARGUMENT');
      if(args.includeArtifact&&row.artifact){
        check(binding.policy.publication!=='verified-git-target','USE_SOURCE_READ',409);
        const content=await this.workflow(office).readArtifact(row.artifact);check(actor.authorized(),'FORBIDDEN',403);
        check(this.store.get(id)?.sequence===row.sequence,'REVISION_CONFLICT',409);return {...row,artifactContent:content};
      }
      return row;
    }
    if(a.operation==='source-list'||a.operation==='source-read'){
      const flow=this.workflow(office);check(flow instanceof DocumentWorkflow,'DOCUMENTATION_PROFILE_REQUIRED',409);const args=object(a.arguments??{});
      if(a.operation==='source-list'){fields(args,['prefix','after']);for(const key of ['prefix','after'])check(args[key]===undefined||typeof args[key]==='string'&&(args[key] as string).length<=512,'INVALID_ARGUMENT');}
      else {fields(args,['file','offset','proposed','previous','diff','rework']);check((args.rework===undefined||typeof args.rework==='boolean')&&(args.diff===undefined||typeof args.diff==='boolean')&&(args.previous===undefined||typeof args.previous==='boolean')&&typeof args.file==='string'&&(args.offset===undefined||Number.isSafeInteger(args.offset))&&(args.proposed===undefined||typeof args.proposed==='boolean'),'INVALID_ARGUMENT');}
      return flow.source(id,actor,args);
    }
    const identity=actor;actor={...identity,authorized:()=>{try{this.requestAuthorization(row);return identity.authorized();}catch{return false;}}};
    check(actor.authorized(),'FORBIDDEN',403);
    if(['list_validators','describe_validator','run_validator'].includes(String(a.operation))){
      const flow=this.workflow(office);check(flow instanceof DocumentWorkflow&&flow.validators,'DOCUMENTATION_PROFILE_REQUIRED',409);
      check(a.sequence===undefined&&typeof a.operation==='string','INVALID_ARGUMENT');
      const args=object(a.arguments??{});
      const available=flow.validators.list(row);
      if(a.operation==='list_validators'){fields(args,[]);return {validators:available,backlinks:!!flow.validators.config(row)?.backlinks};}
      fields(args,a.operation==='describe_validator'?['id']:['id','sha']);
      const item=available.find(x=>x.id===args.id);check(item,'VALIDATOR_DISABLED',403);
      if(a.operation==='describe_validator')return {...item,scope:'Current staged SHA only. Issue document index follows changed Markdown paths, starting at zero.'};
      check(!row.anomaly&&['working','review'].includes(row.execution)&&row.changes&&args.sha===row.changes.sha,'NO_CURRENT_CHANGESET',409);
      const results=await flow.validators.evaluate(row,worker,'manual',args.id);
      check(actor.authorized(),'FORBIDDEN',403);
      return results[0];
    }
    check(Number.isSafeInteger(a.sequence)&&a.sequence===row.sequence,'REVISION_CONFLICT',409);
    const args=object(a.arguments??{}),flow=this.workflow(office),sequence=a.sequence as number;
    if(a.operation==='upload'){fields(args,['digest','bytes','offset','base64']);check(flow instanceof DocumentWorkflow,'DOCUMENTATION_PROFILE_REQUIRED',409);return flow.upload(id,sequence,actor,args as any);}
    if(a.operation==='write-document'){fields(args,['file','key','offset','content','final']);check(flow instanceof DocumentWorkflow,'DOCUMENTATION_PROFILE_REQUIRED',409);return flow.writeDocument(id,sequence,actor,args as any);}
    if(a.operation==='restage-previous'){fields(args,['sha','reason']);check(flow instanceof DocumentWorkflow,'DOCUMENTATION_PROFILE_REQUIRED',409);return flow.restage(id,sequence,actor,text(args.sha,64),text(args.reason,400));}
    if(a.operation==='stage-changes'){fields(args,['files','reason']);check(flow instanceof DocumentWorkflow&&Array.isArray(args.files),'DOCUMENTATION_PROFILE_REQUIRED',409);return flow.stageChanges(id,sequence,actor,args.files as ChangedFile[],args.reason===undefined?undefined:text(args.reason,400));}
    if(a.operation==='approve'){fields(args,[]);check(flow instanceof DocumentWorkflow,'DOCUMENTATION_PROFILE_REQUIRED',409);return flow.approve(id,sequence,actor);}
    if(a.operation==='refresh-base'){fields(args,[]);check(flow instanceof DocumentWorkflow,'DOCUMENTATION_PROFILE_REQUIRED',409);return flow.refreshBase(id,sequence,actor);}
    if(a.operation==='take'&&flow instanceof DocumentWorkflow){fields(args,['sources']);return flow.take(id,sequence,actor,args.sources===undefined?[]:sourceSpecs(args.sources));}
    if(a.operation==='take'){fields(args,[]);return flow.take(id,sequence,actor);}
    if(a.operation==='check-proposal'){fields(args,[]);check(flow instanceof DocumentWorkflow,'DOCUMENTATION_PROFILE_REQUIRED',409);return flow.checkProposal(id,sequence,actor);}
    if(a.operation==='delegate') {
      fields(args,['worker']);check(chief&&row.acceptedBy===worker&&row.execution==='working'&&!row.anomaly,'FORBIDDEN',403);
      await flow.assertOwner();check(actor.authorized(),'FORBIDDEN',403);
      const target=this.actor(text(args.worker,100),office);check(target.role!=='chief','FORBIDDEN',403);
      return this.store.update(id,sequence,'delegated',r=>{
        r.delegates=(r.delegates??[]).filter(d=>d.id!==target.id);
        r.delegates.push({id:target.id,role:target.role as 'writer'|'analyst'|'editor',revision:r.revision,policyHash:r.policyHash});
      });
    }
    if(a.operation==='stage'){fields(args,['file','content']);return flow.stage(id,sequence,actor,text(args.file,200),text(args.content));}
    if(a.operation==='attest'){fields(args,['evidence']);return flow.attest(id,sequence,actor,text(args.evidence,2000));}
    if(a.operation==='final-pr'){fields(args,[]);return flow.finalPr(id,sequence,actor);}
    if(a.operation==='reject'){
      if(flow instanceof DocumentWorkflow){fields(args,['reason']);return flow.reject(id,sequence,actor,args.reason===undefined?undefined:text(args.reason,2000));}
      fields(args,[]);return flow.reject(id,sequence,actor);
    }
    if(a.operation==='revise'){fields(args,[]);return flow.revise(id,sequence,actor);}
    if(a.operation==='merge'){fields(args,[]);return flow.merge(id,sequence,actor);}
    if(a.operation==='deliver'){
      fields(args,['evidence']);return flow.deliver(id,sequence,actor,deliveryEvidence(args.evidence,row.criteria));
    }
    if(a.operation==='complete'){fields(args,[]);return flow.complete(id,sequence,actor);}
    throw Error('EXECUTION_OPERATION_UNSUPPORTED');
  }
}
