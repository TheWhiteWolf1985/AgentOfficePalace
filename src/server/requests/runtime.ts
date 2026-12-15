import { privateFile, requestConfiguration } from './preflight.js';
import { OfficeValidators } from './validators.js';
import { existsSync, mkdirSync, chmodSync } from 'node:fs';
import path from 'node:path';
import type { OfficeBinding } from './contract.js';
import { check, CLOSED_GATES,LIMITS,RequestError } from './contract.js';
import { RequestAuthority, grantFile } from './security.js';
import { RequestStore } from './store.js';
import { RequestForgejo } from './forgejo.js';
import { OfficeRequests } from './service.js';
import { listenRequests } from './http.js';
import { officePackageSource } from '../office-package-export.js';
import { guardOffice } from './guards.js';
import { CONTROLLED_BUILD_QUALIFIED } from './qualification.js';
import { ForgejoFence } from './fence.js';
import { ForgejoProtection } from './protection.js';
import { RequestExecutors, type ExecutionIdentity } from './executors.js';
import { RequestNotifications,queueChiefReview,queueChiefRework,type ChiefNotification } from './notifications.js';
import { DocumentProvider,type ForgejoActor } from './document-provider.js';
import { DocumentGit } from './document-git.js';
import { DocumentBlobs } from './document-blobs.js';
import { DocumentWorkflow } from './document-workflow.js';
import { SshPublisher,type PublisherTarget } from './publisher.js';
import { DeliveryResumeQueue } from './delivery-resume.js';

const prepared=new Map<string,(()=>void)[]>();
/** Fail-closed restrictions are installed before any restored queue or worker starts. */
export function prepareRequestGuards(dataDir:string,floors:{id:string;dir:string;repo?:string;forgejoId?:number}[]) {
  const file=process.env.AGENT_OFFICE_REQUESTS_CONFIG;if(!file)return ()=>{};
  let config:any;try{config=JSON.parse(privateFile(file));}catch{throw new RequestError('INVALID_REQUEST_CONFIGURATION',409);}
  check(config.version===1&&['read-only','controlled'].includes(config.mode),'INVALID_REQUEST_CONFIGURATION',409);
  if(config.mode!=='controlled')return ()=>{};
  check(config.version===1&&Array.isArray(config.offices)&&config.offices.length===1,'INVALID_REQUEST_CONFIGURATION');
  check(!prepared.has(dataDir),'REQUEST_GUARDS_ALREADY_INSTALLED',409);
  const releases=config.offices.map((binding:OfficeBinding)=>{
    const floor=floors.find(f=>f.id===binding.id&&f.repo===binding.repository&&f.forgejoId===binding.repositoryId);
    check(floor,'OFFICE_BINDING_NOT_CURRENT',409);return guardOffice(dataDir,floor.id,floor.dir,binding.server,binding.repository);
  });prepared.set(dataDir,releases);
  return ()=>{for(const release of releases)release();prepared.delete(dataDir);};
}

/** Opt-in only. Production mutations cannot be enabled by editing configuration booleans. */
export async function startRequestRuntime(dataDir:string, officeExists:(b:OfficeBinding)=>boolean,currentWorker?:(id:string,office:string)=>boolean,isolation?:()=>boolean,notification?:ChiefNotification) {
  const file=process.env.AGENT_OFFICE_REQUESTS_CONFIG;if(!file)return;
  const {config,bindings,controlled,binding,documents,auditSocket,validator,historicalPolicies,adoptions}=requestConfiguration(file);
  check(bindings.every(b=>officeExists(b)),'OFFICE_BINDING_NOT_CURRENT',409);
  const authority=new RequestAuthority(config.instance,()=>grantFile(config.grantsFile),Date.now,config.permanentMachineGrants ?? (auditSocket ? false : undefined));
  if(controlled){check(CONTROLLED_BUILD_QUALIFIED&&prepared.has(dataDir)&&currentWorker&&isolation?.()&&notification,'CONTROLLED_RUNTIME_NOT_QUALIFIED',409);}
  let actorBindings:string|undefined;
  const actors=():ForgejoActor[]=>{
    const entries=JSON.parse(privateFile(config.documentActorsFile));check(Array.isArray(entries)&&entries.length>=2&&entries.length<=10,'INVALID_DOCUMENT_ACTORS');
    check(new Set(entries.map(a=>a.worker)).size===entries.length&&new Set(entries.map(a=>a.login)).size===entries.length,'INVALID_DOCUMENT_ACTORS');
    for(const a of entries)check(a&&typeof a.worker==='string'&&typeof a.login==='string'&&/^[\w.-]{1,100}$/.test(a.login)&&['chief','editor'].includes(a.role)&&typeof a.passwordFile==='string','INVALID_DOCUMENT_ACTORS');
    check(entries.filter(a=>a.role==='chief'&&a.worker===binding.chief).length===1&&entries.some(a=>a.role==='editor'),'INVALID_DOCUMENT_ACTORS');
    const snapshot=JSON.stringify(entries.map(a=>[a.worker,a.login,a.role,a.passwordFile]));
    check(actorBindings===undefined||actorBindings===snapshot,'DOCUMENT_ACTOR_BINDING_CHANGED',409);actorBindings=snapshot;
    return entries.map(a=>({...a,password:()=>privateFile(a.passwordFile).trim()}));
  };
  const initialActors=documents?actors():undefined;
  const fence=controlled?new ForgejoFence(path.join(dataDir,'requests','owner.git'),{
    server:config.server,repository:binding.repository,login:config.controllerLogin,token:()=>privateFile(config.trackerTokenFile).trim(),ca:config.caFile
  },config.instance,binding.repositoryId,binding.owner.generation):undefined;
  const protection=controlled?new ForgejoProtection(config.server,()=>privateFile(config.auditTokenFile).trim(),config.controllerLogin,config.administrativeOwner,undefined,config.organizationAudit,
    initialActors?{chief:initialActors.find(a=>a.role==='chief')!.login,editors:initialActors.filter(a=>a.role==='editor').map(a=>a.login)}:undefined,auditSocket):undefined;
  const ownership=fence?async(b:OfficeBinding)=>{
    await protection!.assert(b);await fence.assert();
  }:undefined;
  const documentGit=documents?new DocumentGit(path.join(dataDir,'requests','documents.git'),{server:config.server,repository:binding.repository,login:config.controllerLogin,token:()=>privateFile(config.trackerTokenFile).trim(),ca:config.caFile}):undefined;
  const provider=documents?new DocumentProvider(config.server,()=>privateFile(config.trackerTokenFile).trim(),ownership!,documentGit!,actors):new RequestForgejo(config.server,()=>privateFile(config.trackerTokenFile).trim(),ownership);
  const publisher=documents?new SshPublisher(JSON.parse(privateFile(config.publisherFile)) as PublisherTarget):undefined;
  const blobs=documents?new DocumentBlobs(path.join(dataDir,'requests','blobs')):undefined;
  const ledger=path.join(dataDir,'requests','operations.sqlite3');
  const store=controlled||existsSync(ledger)?new RequestStore(ledger,config.instance,!controlled):undefined;
  const directory=path.join(dataDir,'request-gateway');mkdirSync(directory,{recursive:true,mode:0o755});
  if(process.platform!=='win32')chmodSync(directory,0o755);
  let claimed=false;
  try {
    const identities=()=>{
      const entries=JSON.parse(privateFile(config.executionFile));check(Array.isArray(entries)&&entries.length<=LIMITS.executors,'EXECUTION_IDENTITIES_INVALID');
      for(const row of entries)check(row&&typeof row.id==='string'&&row.id.length<=100&&bindings.some(b=>b.id===row.office)&&['chief','writer','analyst','editor'].includes(row.role),'EXECUTION_IDENTITIES_INVALID');
      check(new Set(entries.map(r=>r.id)).size===entries.length&&entries.filter(r=>r.role==='chief'&&r.id===binding.chief).length===1,'EXECUTION_IDENTITIES_INVALID');
      return entries as ExecutionIdentity[];
    };
    if(controlled)identities();
    const gates=controlled?{providerFence:true,providerGuards:true,allIngresses:true,recovery:true,policyMapping:true,distribution:true}:CLOSED_GATES;
    const documentFlow=documents?new DocumentWorkflow(store!,provider as DocumentProvider,binding,config.instance,blobs!,publisher!,Date.now,validator,adoptions,new OfficeValidators(dataDir,store!,documentGit!)):undefined;
    const service=new OfficeRequests(config.instance,authority,bindings,provider,store,gates,Date.now,officePackageSource(),documentFlow?()=>documentFlow:undefined,
      (office,hash)=>office===binding?.id?historicalPolicies.get(hash):undefined);
    const executors=controlled?new RequestExecutors(store!,bindings,id=>service.workflow(id),identities,currentWorker!,row=>authority.receipt(row)):undefined;
    if(fence){
      await protection!.assert(binding);
      if(documentFlow){
        if(binding.policy.issueLabels)await (provider as DocumentProvider).phaseLabelIds(binding);
        // No listener or agent capability is exposed until recovery and the remote
        // inventory pass. A crashed holder still requires explicit provider fencing.
        await fence.claim();claimed=true;
        for(const row of store!.pending(binding.id))if(store!.effects(row.id).some(e=>e.operation.startsWith('document-')&&e.state!=='done'))
          await documentFlow.recover(row.id,(id,r)=>executors!.recoveryActor(id,r.office,r));
        await provider.auditLedger(binding,store!);
      }else{await provider.auditLedger(binding,store!);await fence.claim();claimed=true;}
    }
    const resumeQueue=new DeliveryResumeQueue(async command=>{
      check(documents&&documentFlow&&executors,'DOCUMENTATION_PROFILE_REQUIRED',409);check(command.office===binding.id,'NOT_FOUND',404);
      await executors.recover(command.request,async()=>{
        const row=store!.get(command.request);check(row&&row.office===binding.id,'NOT_FOUND',404);
        // The intent is already durable: skip it even after grant expiry. This
        // authorizes nothing; pending effects retain their own live authorization.
        if(documentFlow.deliveryResumeRecorded(row.id,command.sequence,command.key))return;
        await documentFlow.resumeDelivery(row.id,command.sequence,executors.recoveryActor(binding.chief,binding.id,row),command.key);
      });
    });
    const resumeDeliveries=async()=>{
      if(!config.deliveryResumesFile||!controlled)return;check(documents&&documentFlow&&executors,'DOCUMENTATION_PROFILE_REQUIRED',409);
      await resumeQueue.run(config.deliveryResumesFile);
    };
    // Replays from an existing private operator file are checked before exposing a listener.
    await resumeDeliveries();
    let running=false,stopped=false,pumping:Promise<void>|undefined;
    const failed=(id:string,error:unknown)=>{
      try{
        const current=store!.get(id),code=error instanceof RequestError?error.code:'OPERATION_UNAVAILABLE';
        if(current&&current.blocked?.code!==code)store!.update(id,current.sequence,'operation-blocked',row=>{row.blocked={code,at:Date.now()};});
      }catch{service.failClosed();console.warn('Office request persistence unavailable; mutations suspended.');}
    };
    const reconcilePhase=async(id:string)=>{
      if(!documentFlow||!binding.policy.issueLabels)return true;
      const current=store!.get(id)!;
      const authorize=()=>{check(!stopped,'STOPPING',503);authority.receipt(current);};
      try{
        await documentFlow.reconcilePhase(current,authorize);
        if(current.blocked?.code==='TRACKER_PHASE_UNAVAILABLE'){
          const next=store!.update(id,current.sequence,'tracker-phase-restored',r=>{delete r.blocked;});
          await documentFlow.reconcilePhase(next,authorize);
        }
        return true;
      }catch(error){
        if(error instanceof RequestError&&error.code==='REVISION_CONFLICT')return false;
        if(!current.blocked||current.blocked.code==='TRACKER_PHASE_UNAVAILABLE')
          failed(id,new RequestError('TRACKER_PHASE_UNAVAILABLE',503));
        return false;
      }
    };
    const pump=async()=>{
      if(running||stopped||!controlled||!service.healthy())return;running=true;
      try{for(const b of bindings){
        if(documentFlow)for(const row of store!.openForPhaseLabels(b.id)){
          if(row.execution==='review'&&row.pr?.state==='open'&&!row.chiefApproval)queueChiefReview(store!,b,row.id);
          if(row.execution==='working'&&row.pr?.state==='closed'&&!row.changes)queueChiefRework(store!,b,row.id);
        }
        const pending=store!.pending(b.id),handled=new Set(pending.map(row=>row.id));
        for(const row of pending) {
        if(stopped)break;
        const processRequest=async()=>{
        if(store!.effects(row.id).some(e=>e.operation==='register'&&e.state!=='done'))
          await service.workflow(b.id).register(row.id,()=>{check(!stopped,'STOPPING',503);authority.receipt(row);}).catch(error=>failed(row.id,error));
        if(store!.get(row.id)?.issue)for(const effect of store!.effects(row.id).filter(e=>e.operation==='clarify'&&e.state!=='done')) {
          const payload=JSON.parse(effect.payload);
          await service.workflow(b.id).syncClarification(row.id,effect.id,()=>{check(!stopped,'STOPPING',503);authority.clarification(row,payload.authorization);}).catch(error=>failed(row.id,error));
        }
        if(documentFlow&&store!.effects(row.id).some(e=>e.operation.startsWith('document-')&&e.state!=='done'))
          await documentFlow.recover(row.id,(id,r)=>executors!.recoveryActor(id,r.office,r)).catch(error=>failed(row.id,error));
        if(!await reconcilePhase(row.id))return;
        if(documentFlow&&store!.effects(row.id).some(e=>e.operation==='publish'&&e.state!=='done'))
          await documentFlow.publish(row.id,()=>{check(!stopped,'STOPPING',503);authority.receipt(store!.get(row.id)!);}).catch(error=>failed(row.id,error));
        if(!await reconcilePhase(row.id))return;
        for(const effect of store!.effects(row.id).filter(e=>e.operation==='notify-chief'&&e.state==='prepared')) {
          const current=store!.get(row.id)!,payload=JSON.parse(effect.payload);
          try{new RequestNotifications(store!,b,notification!).deliver(current,effect,()=>{
            check(!stopped,'STOPPING',503);payload.action==='clarify'?authority.clarification(current,payload.authorization):authority.receipt(current);
          });}catch(error){failed(row.id,error);}
        }
        };
        if(executors)await executors.recover(row.id,processRequest);else await processRequest();
        }
        if(documentFlow&&b.policy.issueLabels)for(const row of store!.openForPhaseLabels(b.id)){
          if(stopped)break;
          if(!handled.has(row.id))await executors!.recover(row.id,async()=>{await reconcilePhase(row.id);});
        }
      }if(!stopped)await resumeDeliveries();}catch{service.failClosed();console.warn('Office request recovery unavailable; mutations suspended.');}finally{running=false;}
    };
    const socket=process.platform==='win32'?'\\\\.\\pipe\\aop-requests-'+config.instance:path.join(directory,'requests.sock');
    const server=await listenRequests(service,socket);
    const timer=controlled?setInterval(()=>{if(!running)pumping=pump();},2000):undefined;
    let stopPromise:Promise<void>|undefined;
    return {service,executors,socket,stop:()=>{
      if(stopPromise)return stopPromise;
      stopped=true;if(timer)clearInterval(timer);server.close();
      const stoppingExecutors=executors?.stop(),stoppingService=service.stop();
      const finish=async()=>{
        await pumping;await stoppingExecutors;await stoppingService;
        // An uncertain effect keeps the lease fenced. Recovery is an explicit operator action.
        try{
          const drained=store&&!store.db.prepare("SELECT id FROM effects WHERE operation NOT IN ('notify-chief','publish') AND state IN ('started','uncertain') LIMIT 1").get();
          if(fence&&drained)await fence.release(true);
        }finally{if(store?.db.open)store.close();}
      };
      stopPromise=finish();return stopPromise;
    }};
  }catch(e){
    try{if(claimed&&fence&&store&&!store.db.prepare("SELECT id FROM effects WHERE operation NOT IN ('notify-chief','publish') AND state IN ('started','uncertain') LIMIT 1").get())await fence.release(true);}
    finally{store?.close();}throw e;
  }
}
