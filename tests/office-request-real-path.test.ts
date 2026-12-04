import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { requestFixture } from './support/request-fixture.js';
import { RequestForgejo } from '../src/server/requests/forgejo.js';
import { RequestExecutors } from '../src/server/requests/executors.js';
import { startHookServer } from '../src/server/hooks/server.js';
import { codexMcpArgs } from '../src/server/office-workers.js';
import { handleMcp } from '../bin/office-workers.js';
import { peerRequestPrompt } from '../src/server/peer-requests.js';
import { loadConfig } from '../src/server/config.js';
import { startServer } from '../src/server/server.js';

test('server shutdown is awaitable and idempotent through listener closure',async t=>{
 const f=requestFixture(t),cfg=loadConfig(['--home',path.join(f.dir,'app'),'--password','synthetic-only','--no-open']);cfg.port=0;
 const app=await startServer(cfg,{publicDir:f.dir,backgroundPlugins:false});assert(app.server.listening);
 const first=app.shutdown();assert.equal(typeof first.then,'function');assert.equal(app.shutdown(),first);await first;assert.equal(app.server.listening,false);
});

test('peer prompts distinguish reply tickets from the controlled business request',()=>{
 const prompt=peerRequestPrompt('reply-id','Synthetic lead',{officeRequest:'business-id',revision:2});
 assert(prompt.startsWith('[Office request reply-id]'));assert(prompt.includes('Controlled Office request: business-id, revision 2'));
 assert(!peerRequestPrompt('reply-id','Synthetic lead').includes('Controlled Office request:'));
});

test('real Codex MCP child inherits the controlled profile and approves only guarded tools',()=>{
 const args=codexMcpArgs('/office-bridge/office-workers.mjs',true,true);
 assert(args.some(v=>v.includes('.env_vars=')&&v.includes('AGENT_OFFICE_CONTROLLED_REQUESTS')));
 for(const name of ['list_workers','tell_worker','office_request'])assert(args.includes('mcp_servers.agent-office.tools.'+name+'.approval_mode="approve"'));
 assert(!args.some(v=>v.includes('office_repository')||v.includes('use_office_tool')));
});

test('artifact content is pinned, bounded, UTF-8 and digest verified',async t=>{
 const f=requestFixture(t),bytes=Buffer.from('# Fictional\n'),artifact={sha:'a'.repeat(40),path:'documents/00000000-0000-4000-8000-000000000001.md',digest:createHash('sha256').update(bytes).digest('hex')};
 let content=bytes,url='';const provider=new RequestForgejo(f.binding.server,()=>'',undefined,(async(u:any)=>{url=String(u);return Response.json({encoding:'base64',content:content.toString('base64')});}) as any);
 assert.equal(await provider.readArtifact(f.binding,artifact),bytes.toString());assert(url.endsWith('?ref='+artifact.sha));
 content=Buffer.from('changed');await assert.rejects(provider.readArtifact(f.binding,artifact),/ARTIFACT_CHANGED/);
 content=Buffer.from([0xff]);await assert.rejects(provider.readArtifact(f.binding,{...artifact,digest:createHash('sha256').update(content).digest('hex')}),/encoded data/);
 content=Buffer.alloc(16385);await assert.rejects(provider.readArtifact(f.binding,{...artifact,digest:createHash('sha256').update(content).digest('hex')}),/ARTIFACT_CHANGED/);
});

test('executor artifact read is opt-in and rechecks revocation and concurrent revisions',async t=>{
 const f=requestFixture(t),received=await f.submit(),flow=f.service.workflow('documents');let row=await flow.register(received.request,()=>{});row=await flow.take(row.id,row.sequence,f.actor('chief','chief'));row=await flow.artifact(row.id,row.sequence,f.actor('chief','chief'),f.artifact);
 const people=[{id:'chief',office:'documents',role:'chief' as const,revoked:false}];
 const api=new RequestExecutors(f.store,[f.binding],()=>flow,()=>people,()=>true);
 (f.provider as any).readArtifact=async()=> '# Fictional';
 const call=()=>api.call('chief','documents',{operation:'read',request:row.id,arguments:{includeArtifact:true}});
 assert.equal((await call() as any).artifactContent,'# Fictional');assert.equal((await api.call('chief','documents',{operation:'read',request:row.id}) as any).artifactContent,undefined);
 (f.provider as any).readArtifact=async()=>{people[0].revoked=true;return 'private';};await assert.rejects(call(),/FORBIDDEN/);
 people[0].revoked=false;(f.provider as any).readArtifact=async()=>{f.store.update(row.id,row.sequence,'concurrent',r=>{r.title='changed';});return 'old';};await assert.rejects(call(),/REVISION_CONFLICT/);
});

test('controlled requests traverse the real startHookServer Unix router', {skip:process.platform==='win32'},async t=>{
 const f=requestFixture(t),old=process.env.AGENT_OFFICE_CODEX_RUNTIME;process.env.AGENT_OFFICE_CODEX_RUNTIME=path.join(f.dir,'runtime');mkdirSync(process.env.AGENT_OFFICE_CODEX_RUNTIME);
 let calls=0;const ctx:any={cfg:{dataDir:f.dir},workerFloor:(id:string)=>id==='chief'?{id:'documents',workers:{authenticate:(_id:string,token:string)=>token==='test-only'?{id:'chief',kind:'agent',runtime:'docker'}:undefined}}:undefined,
 requestServices:{executors:{call:async()=>{calls++;return {verified:true};}}}};
 const {hookServer,hookPort}=await startHookServer(ctx);t.after(async()=>{await new Promise<void>(r=>hookServer.close(()=>r()));if(old===undefined)delete process.env.AGENT_OFFICE_CODEX_RUNTIME;else process.env.AGENT_OFFICE_CODEX_RUNTIME=old;});
 const unix=path.join(process.env.AGENT_OFFICE_CODEX_RUNTIME,'bridge/hooks.sock');
 const call=(worker:string,token:string,socket=true)=>new Promise<{status:number;body:any}>((resolve,reject)=>{
  const r=http.request({...socket?{socketPath:unix}:{hostname:'127.0.0.1',port:hookPort},path:'/office/workers/requests?worker='+worker,method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}},res=>{let s='';res.on('data',c=>s+=c);res.on('end',()=>resolve({status:res.statusCode!,body:JSON.parse(s)}));});r.on('error',reject);r.end(JSON.stringify({operation:'policy'}));
 });
 assert.equal((await call('chief','test-only')).status,200);assert.equal(calls,1);
 const tool=await handleMcp({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'office_request',arguments:{operation:'policy'}}},{env:{AGENT_OFFICE_HOOK_SOCKET:unix,AGENT_OFFICE_WORKER_ID:'chief',AGENT_OFFICE_HOOK_TOKEN:'test-only',AGENT_OFFICE_CONTROLLED_REQUESTS:'1'},fetch});
 assert(!tool.result.isError);assert.equal(JSON.parse(tool.result.content[0].text).verified,true);assert.equal(calls,2);
 assert.equal((await call('other','test-only')).status,401);assert.equal((await call('chief','wrong')).status,401);
 assert.equal((await call('chief','test-only',false)).status,403);assert.equal(calls,2);
});
