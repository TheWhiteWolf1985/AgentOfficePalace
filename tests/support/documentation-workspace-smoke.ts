/** Actual Codex and kernel mount probe; synthetic task-owned worker only. */
import assert from'node:assert/strict';import{readFileSync,writeFileSync,existsSync,mkdirSync,unlinkSync,readdirSync}from'node:fs';import path from'node:path';import{createHash}from'node:crypto';
import{documentationEnvironment,DOC_QA,writePrivate}from'./documentation-environment.js';import{startServer}from'../../src/server/server.js';import{docker}from'../../src/server/workers/docker.js';
import{RequestExecutors}from'../../src/server/requests/executors.js';
let app:any,floor:any,id:string|undefined,marker:string|undefined;
let policyCalls=0;const actual=RequestExecutors.prototype.call;RequestExecutors.prototype.call=async function(worker,office,input){assert.equal((input as any)?.operation,'policy','Smoke does not permit business operations');policyCalls++;return actual.call(this,worker,office,input);};
try{
 const e=await documentationEnvironment();id=e.ids[0];const runtime=process.env.AGENT_OFFICE_CODEX_RUNTIME;assert.equal(runtime,path.join(DOC_QA,'runtime'));
 const old=path.join(runtime!,'workers',id,'workspace');assert.ok(existsSync(old));marker=path.join(old,'synthetic-private-workspace-probe.md');assert.ok(!existsSync(marker));writeFileSync(marker,'synthetic private source must stay outside controlled container\n',{mode:0o600});
 process.env.AGENT_OFFICE_REQUESTS_CONFIG=path.join(e.privateDir,'configuration.json');app=await startServer(e.cfg,{backgroundPlugins:false});floor=app.floors().find((f:any)=>f.id===e.binding.id);assert.ok(floor);
 const error=floor.workers.resume(id,'Synthetic workspace isolation smoke only: call agent-office.office_request policy once and report that the controlled operations are available. Do not take, change, delegate, publish or complete any request. Do not use shell, Git, files or other tools. This is separate from the completed documentation chain.');assert.equal(error,undefined);
 for(let n=0;n<240;n++){const w=floor.workers.get(id);if(w.status==='done'&&w.sessionId)break;if(['exited','needs_input','offline'].includes(w.status))throw Error('Real Codex smoke blocked: '+w.status);await new Promise(r=>setTimeout(r,1000));}
 assert.equal(floor.workers.get(id).status,'done');assert.ok(policyCalls>0,'Actual Codex did not call policy');const c=JSON.parse(await docker(['inspect','aop-codex-'+id]))[0],m=c.Mounts.find((m:any)=>m.Destination==='/workspace');
 assert.equal(m.Source,path.join(runtime!,'workers',id,'controlled-workspace'));assert.equal(m.RW,false);assert.equal(c.HostConfig.ReadonlyRootfs,true);assert.equal(c.HostConfig.Privileged,false);assert.deepEqual(readdirSync(m.Source),[]);
 await docker(['exec',c.Id,'/bin/sh','-ec','test ! -e /workspace/synthetic-private-workspace-probe.md; test ! -e /workspace/.git; if touch /workspace/forbidden 2>/dev/null; then exit 1; fi']);
 assert.equal(readFileSync(marker,'utf8'),'synthetic private source must stay outside controlled container\n');
 const directory=path.join(runtime!,'workers',id,'home/.codex/sessions'),session=floor.workers.get(id).sessionId;
 const file=readdirSync(directory,{recursive:true}).map(p=>path.join(directory,String(p))).filter(p=>p.endsWith('.jsonl')).find(p=>{const first=JSON.parse(readFileSync(p,'utf8').split('\n').find(Boolean)!);return first.type==='session_meta'&&first.payload.id===session;});assert.ok(file);
 const bytes=readFileSync(file!),rows=bytes.toString('utf8').split('\n').filter(Boolean).map(s=>JSON.parse(s));const messages=rows.filter(r=>r.type==='response_item'&&r.payload?.type==='message'&&r.payload.role==='assistant');assert.ok(messages.length);
 writePrivate(path.join(DOC_QA,'workspace-smoke.json'),{passed:true,worker:id,session,policyCalls,readOnlyEmptyWorkspace:true,oldWorkspacePreserved:true,readDenied:true,writeDenied:true,realCodex:true,transcriptBytes:bytes.length,transcriptSha256:createHash('sha256').update(bytes).digest('hex'),lastAssistant:messages.at(-1).payload});
 console.log('Actual Codex policy call and rootless read-only workspace kernel probe passed');
}catch(error){writePrivate(path.join(DOC_QA,'workspace-smoke.json'),{passed:false,error:error instanceof Error?error.message:'error'});process.exitCode=1;}
finally{if(floor&&id)await floor.workers.pauseContainer(id).catch(()=>{});await app?.shutdown();if(marker&&existsSync(marker)){assert.equal(readFileSync(marker,'utf8'),'synthetic private source must stay outside controlled container\n');unlinkSync(marker);}setTimeout(()=>process.exit(process.exitCode??0),1000).unref();}
