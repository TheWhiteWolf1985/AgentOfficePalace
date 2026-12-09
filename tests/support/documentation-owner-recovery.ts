/** Explicit operator crash-recovery qualification on the task-owned fixture only. */
import assert from'node:assert/strict';import{readFileSync,existsSync}from'node:fs';import path from'node:path';import{randomBytes}from'node:crypto';
import{documentationEnvironment,DOC_QA,writePrivate}from'./documentation-environment.js';import{ForgejoFence}from'../../src/server/requests/fence.js';import{RequestStore}from'../../src/server/requests/store.js';
const e=await documentationEnvironment(),f=e.f,admin=JSON.parse(readFileSync(path.join(DOC_QA,'forgejo/admin.json'),'utf8'));
assert.equal(admin.isolated,true);assert.equal(admin.server,'https://127.0.0.1:53212/');const from=Number(process.env.AOP_RECOVERY_FROM??'1'),to=from+1;assert.ok([1,2].includes(from));assert.equal(f.fenceGeneration??1,from);
assert.equal(existsSync(path.join(e.cfg.dataDir,'request-gateway/requests.sock')),false,'Old listener must be absent');
const store=new RequestStore(path.join(e.cfg.dataDir,'requests/operations.sqlite3'),f.instance,true);
const pending=store.db.prepare("select operation,state from effects where state in ('started','uncertain')").all();if(from===1)assert.equal(pending.length,0);else{assert.equal(pending.length,1);assert.equal(pending[0].operation,'document-stage');assert.ok(existsSync(path.join(DOC_QA,'transcripts-blocked-rework/manifest.json')));}store.close();
const old=[f.controller,f.chief,f.editor].map(a=>({...a})),oldToken=f.controllerToken,proof=path.join(DOC_QA,from===1?'operator-owner-recovery.json':'operator-owner-recovery-2-3.json');assert.equal(existsSync(proof),false);
let token=oldToken;
const auth=(a:any)=>'Basic '+Buffer.from(a.login+':'+a.password).toString('base64');
const api=async(route:string,method='GET',body?:unknown,authorization=auth({login:admin.username,password:admin.password}))=>{
 const r=await fetch(new URL('/api/v1'+route,f.server),{method,redirect:'error',headers:{Authorization:authorization,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
 assert.ok(r.ok,'Synthetic provisioning HTTP '+r.status);return r.status===204?undefined:r.json();};
const before=await e.provider.head(e.binding),next=new ForgejoFence(path.join(e.cfg.dataDir,'requests/operator-owner-recovery.git'),{server:f.server,repository:f.repository,login:f.controller.login,token:()=>token,ca:path.join(DOC_QA,'qa.crt')},f.instance,f.repositoryId,to);
await next.transfer(async state=>{
 assert.equal(state.instance,f.instance);assert.equal(state.generation,from);
 const pending={instance:f.instance,repositoryId:f.repositoryId,generation:to,actors:old.map(a=>({login:a.login,password:randomBytes(24).toString('base64url')}))};writePrivate(path.join(DOC_QA,'publisher-private/recovery-pending-'+to+'.json'),pending);
 for(const a of pending.actors){assert.ok(a.login.startsWith(f.repository.split('/')[0].replace(/-owner$/,'')+'-'));
  await api('/admin/users/'+a.login,'PATCH',{login_name:a.login,source_id:0,prohibit_login:true});
  for(const t of await api('/admin/users/'+a.login+'/tokens'))await api('/admin/users/'+a.login+'/tokens/'+t.id,'DELETE');
  await api('/admin/users/'+a.login,'PATCH',{login_name:a.login,source_id:0,password:a.password,must_change_password:false,prohibit_login:false});
  const verified=await api('/user','GET',undefined,auth(a));assert.equal(verified.login,a.login);
  if(a.login===f.controller.login)f.controller.password=a.password;else if(a.login===f.chief.login)f.chief.password=a.password;else f.editor.password=a.password;
 }
 for(const a of old){const denied=await fetch(new URL('/api/v1/repos/'+f.repository,f.server),{headers:{Authorization:auth(a)},redirect:'error'});assert.equal(denied.ok,false);await denied.body?.cancel();}
 const denied=await fetch(new URL('/api/v1/repos/'+f.repository,f.server),{headers:{Authorization:'token '+oldToken},redirect:'error'});assert.equal(denied.ok,false);await denied.body?.cancel();
 const created=await api('/users/'+f.controller.login+'/tokens','POST',{name:'documentation-controller-recovery-'+to,scopes:['write:repository','write:issue'],repositories:[{owner:f.repository.split('/')[0],name:f.repository.split('/')[1]}]},auth(f.controller));
 token=created.sha1;f.controllerToken=token;f.fenceGeneration=to;writePrivate(path.join(DOC_QA,'publisher-private/fixture.json'),f);
});
if(from===1){await next.claim();await next.assert();await next.release(true);}const after=await e.provider.head(e.binding);assert.equal(before,after);
writePrivate(proof,{from,to,pendingIntentsPreserved:pending.length,instance:f.instance,repositoryId:f.repositoryId,oldPrincipals:old.map(a=>a.login),allOldCredentialsDenied:true,defaultBranchUnchanged:before,historyPreserved:true,at:Date.now()});
console.log('Explicit owner recovery verified: all old provider credentials fenced, generation advanced, history preserved');
