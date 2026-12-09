/** Shared synthetic environment for the deterministic dry run and subsequent real-agent acceptance. */
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {loadConfig} from '../../src/server/config.js';
import {FloorRegistry} from '../../src/server/floor-registry.js';
import {AgentRegistry} from '../../src/server/agent-registry.js';
import {documentationPolicy} from '../../src/server/requests/policy.js';
import {machineGrant} from '../../src/server/requests/security.js';
import {DocumentGit} from '../../src/server/requests/document-git.js';
import {DocumentProvider} from '../../src/server/requests/document-provider.js';
import {ForgejoProtection} from '../../src/server/requests/protection.js';
import {ForgejoFence} from '../../src/server/requests/fence.js';
import {DocumentBlobs} from '../../src/server/requests/document-blobs.js';
import {SshPublisher} from '../../src/server/requests/publisher.js';
import type {OfficeBinding,Grant} from '../../src/server/requests/contract.js';

export const DOC_QA='/var/lib/agent-office-palace/doc-qa-20261209';
export const writePrivate=(file:string,value:unknown)=>writeFileSync(file,typeof value==='string'?value:JSON.stringify(value),{mode:0o600});
export async function documentationEnvironment(){
  if(process.env.AOP_DOCUMENTATION_QA!==DOC_QA)throw Error('Explicit isolated documentation test required');
  const marker=JSON.parse(readFileSync(path.join(DOC_QA,'owner.json'),'utf8'));if(marker.task!=='documentation-production-20261209')throw Error('Wrong fixture owner');
  const fixtureFile=path.join(DOC_QA,'publisher-private/fixture.json'),f=JSON.parse(readFileSync(fixtureFile,'utf8'));
  const roles=['chief','writer','writer','writer','analyst','analyst','analyst','editor','editor','editor'] as const;
  if(!f.ids){f.ids=roles.map(()=>randomBytes(6).toString('hex'));writePrivate(fixtureFile,f);}
  const ids=f.ids as string[],people=ids.map((id,i)=>({id,office:f.office,role:roles[i]}));
  const privateDir=path.join(DOC_QA,'pilot-private');mkdirSync(privateDir,{recursive:true,mode:0o700});
  const argsFile=path.join(privateDir,'app-arguments.json');
  if(!existsSync(argsFile))writePrivate(argsFile,['--home',path.join(DOC_QA,'pilot-home'),'--projects',path.join(DOC_QA,'projects'),'--host','127.0.0.1','--port','53412','--tls-cert',path.join(DOC_QA,'qa.crt'),'--tls-key',path.join(DOC_QA,'qa.key'),'--agent','codex','--password',randomBytes(24).toString('base64url'),'--no-open','--max-workers','12']);
  const cfg=loadConfig(JSON.parse(readFileSync(argsFile,'utf8'))),work=path.join(DOC_QA,'pilot-workspace');
  if(!existsSync(work)){mkdirSync(work,{recursive:true});execFileSync('git',['init','-q',work]);execFileSync('git',['-C',work,'-c','user.name=Synthetic','-c','user.email=qa@office.invalid','commit','--allow-empty','-qm','Synthetic documentation workspace']);}
  mkdirSync(path.join(work,'.agent-office'),{recursive:true,mode:0o700});
  const floors=new FloorRegistry(cfg.dataDir);const existing=floors.read();
  if(!existing.length)floors.write([{id:f.office,name:'Synthetic documentation QA',dir:work,repo:f.repository,forgejoId:f.repositoryId,palette:0,addedBy:'QA',addedAt:Date.now()}]);
  else if(existing.length!==1||existing[0].id!==f.office)throw Error('Unexpected existing QA office');
  const agents=new AgentRegistry(cfg.dataDir,f.office);const saved=agents.load();
  if(!saved.length)agents.save(ids.map((id,i)=>({id,name:'QA '+['Chief','Writing lead','Writer A','Writer B','Analysis lead','Analyst A','Analyst B','Editing lead','Editor A','Editor B'][i],deskId:i?'desk-'+i:'chief-desk',kind:'agent',provider:'codex',runtime:'docker',sharedCodexLogin:true,paused:true,
    assignment:{role:i?'operator':'chief',tenure:'temporary'},owner:'synthetic-documentation-qa',createdBy:'QA',createdAt:Date.now()+i,color:'#118ab2',status:'offline',acked:true,cols:120,rows:35,viewers:[],viewerIds:[],midTurn:false,model:'gpt-6.1-terra',effort:'low'})));
  else if(saved.length!==10||saved.some(a=>!ids.includes(a.id)))throw Error('Unexpected existing QA agents');
  const target=JSON.parse(readFileSync(path.join(DOC_QA,'publisher-private/target.json'),'utf8'));
  const policy=documentationPolicy();policy.id='synthetic-multifile-documentation';policy.publication='verified-git-target';
  policy.documentation={version:1,target:target.id,allowed:['pages/','indexes/'],protected:['pages/private/'],sources:['sources/'],reviewers:{writing:2,analysis:2,editing:2},maxFiles:32,maxFileBytes:1048576,maxTotalBytes:4194304};
  policy.guidance+=' This synthetic profile permits create/update of authorized Markdown pages and indexes only. Two writers, two analysts and two editors attest the exact same change-set SHA in that order. The authorized editing lead opens the PR; the distinct chief approves and merges it. A rejected PR closes and the same issue returns to writing, with renewed gates before a new PR. Merge automatically schedules the configured target publication; never use shell/Git or manually publish. The chief waits for the physical target receipt, verifies every criterion, attests delivery and only then completes the issue. Source facts are fictitious. A finished turn or merged PR is not completion.';
  const generation=f.fenceGeneration??1;
  const binding:OfficeBinding={id:f.office,name:'Synthetic documentation',chief:ids[0],provider:'forgejo',server:f.server,repositoryId:f.repositoryId,repository:f.repository,owner:{instance:f.instance,generation},policy};
  const grantFile=path.join(privateDir,'grants.json'),accessFile=path.join(privateDir,'requester.json');
  if(!existsSync(grantFile)){const g=machineGrant(f.instance,'synthetic-requester',[f.office],['discover','read','submit','clarify']);writePrivate(grantFile,[g.grant]);writePrivate(accessFile,{instance:f.instance,token:g.token});}
  const access=JSON.parse(readFileSync(accessFile,'utf8'));
  writePrivate(path.join(privateDir,'executors.json'),people);writePrivate(path.join(privateDir,'tracker-token'),f.controllerToken);writePrivate(path.join(privateDir,'audit-token'),f.auditToken);
  writePrivate(path.join(privateDir,'chief-password'),f.chief.password);writePrivate(path.join(privateDir,'editor-password'),f.editor.password);
  writePrivate(path.join(privateDir,'document-actors.json'),[{worker:ids[0],role:'chief',login:f.chief.login,passwordFile:path.join(privateDir,'chief-password')},{worker:ids[7],role:'editor',login:f.editor.login,passwordFile:path.join(privateDir,'editor-password')}]);
  const config={version:1,mode:'controlled',instance:f.instance,server:f.server,offices:[binding],grantsFile:grantFile,executionFile:path.join(privateDir,'executors.json'),trackerTokenFile:path.join(privateDir,'tracker-token'),auditTokenFile:path.join(privateDir,'audit-token'),
    controllerLogin:f.controller.login,administrativeOwner:f.owner.login,caFile:path.join(DOC_QA,'qa.crt'),documentActorsFile:path.join(privateDir,'document-actors.json'),publisherFile:path.join(DOC_QA,'publisher-private/target.json')};
  writePrivate(path.join(privateDir,'configuration.json'),config);
  const identity={server:f.server,repository:f.repository,login:f.controller.login,token:()=>f.controllerToken,ca:path.join(DOC_QA,'qa.crt')};
  const fence=new ForgejoFence(path.join(cfg.dataDir,'requests/owner.git'),identity,f.instance,f.repositoryId,generation),git=new DocumentGit(path.join(cfg.dataDir,'requests/documents.git'),identity);
  const protection=new ForgejoProtection(f.server,()=>f.auditToken,f.controller.login,f.owner.login,undefined,undefined,{chief:f.chief.login,editors:[f.editor.login]});
  const provider=new DocumentProvider(f.server,()=>f.controllerToken,async b=>{await protection.assert(b);await fence.assert();},git,()=>[{worker:ids[0],login:f.chief.login,role:'chief',password:()=>f.chief.password},{worker:ids[7],login:f.editor.login,role:'editor',password:()=>f.editor.password}]);
  const api=async(suffix:string,method='GET',body?:unknown)=>{const response=await fetch(new URL('/api/v1/repos/'+f.repository+suffix,f.server),{method,redirect:'error',headers:{Authorization:'Basic '+Buffer.from(f.owner.login+':'+f.owner.password).toString('base64'),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10_000)});if(!response.ok)throw Error('Synthetic fixture API '+response.status);return response.status===204?undefined:response.json();};
  if(!existsSync(path.join(privateDir,'provider-provisioned.json'))){
    await fence.provision();
    await api('/branch_protections','POST',{branch_name:'main',rule_name:'main',enable_push:false,enable_merge_whitelist:true,merge_whitelist_usernames:[f.chief.login],apply_to_admins:true,required_approvals:1,enable_approvals_whitelist:true,approvals_whitelist_username:[f.chief.login],dismiss_stale_approvals:true,block_on_rejected_reviews:true,block_on_outdated_branch:true});
    await api('/branch_protections','POST',{branch_name:'aop-control',rule_name:'aop-control',enable_push:true,enable_push_whitelist:true,push_whitelist_usernames:[f.controller.login],enable_merge_whitelist:true,merge_whitelist_usernames:[f.controller.login],apply_to_admins:true});
    writePrivate(path.join(privateDir,'provider-provisioned.json'),{instance:f.instance,repositoryId:f.repositoryId});
  }
  await protection.assert(binding);
  return {cfg,config,f,ids,people,privateDir,grantFile,access,binding,fence,provider,git,api,publisher:new SshPublisher(target),blobs:new DocumentBlobs(path.join(cfg.dataDir,'requests/blobs'))};
}
