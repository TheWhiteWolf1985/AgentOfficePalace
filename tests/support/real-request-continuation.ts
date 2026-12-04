/** Resume the isolated pilot without recreating identities, grants, or requests. */
import {readFileSync,writeFileSync,mkdirSync,existsSync,copyFileSync,readdirSync,appendFileSync}from 'node:fs';
import path from 'node:path';import {randomUUID}from 'node:crypto';
import{loadConfig}from '../../src/server/config.js';import{startServer}from '../../src/server/server.js';
import{RequestStore}from '../../src/server/requests/store.js';import{RequestExecutors}from '../../src/server/requests/executors.js';
import{docker}from '../../src/server/workers/docker.js';
const q=process.env.AOP_REAL_QA_ROOT;if(q!=='/var/lib/agent-office-palace/mcp-qa-20261203')throw Error('Explicit QA required');
const meta=JSON.parse(readFileSync(path.join(q,'real-pilot-public.json'),'utf8')),configFile=path.join(q,'pilot-private/configuration.json'),config=JSON.parse(readFileSync(configFile,'utf8'));
const ids:string[]=meta.ids,instance:string=meta.instance,office:string=meta.office,grant=JSON.parse(readFileSync(path.join(q,'pilot-private/desktop-requester.json'),'utf8'));
process.env.AGENT_OFFICE_REQUESTS_CONFIG=configFile;
const write=(file:string,value:unknown)=>writeFileSync(file,typeof value==='string'?value:JSON.stringify(value),{mode:0o600});
const status=(state:string,data:object={})=>write(path.join(q,'real-pilot-status.json'),{state,at:Date.now(),...data});
const cfg=loadConfig(['--home',path.join(q,'pilot-home'),'--host','127.0.0.1','--port','53213','--agent','codex','--max-workers','12','--no-open']);
const sdk=new URL('../../bin/office-ingress/node_modules/@modelcontextprotocol/sdk/dist/esm/',import.meta.url);
const{Client}=await import(new URL('client/index.js',sdk).href);const{StreamableHTTPClientTransport}=await import(new URL('client/streamableHttp.js',sdk).href);const{startAdapter}=await import('../../bin/office-ingress/server.mjs');
let app:any,adapter:any,client:any,store:RequestStore|undefined,interrupted=false;process.on('SIGTERM',()=>{interrupted=true;});
const originalCall=RequestExecutors.prototype.call;
RequestExecutors.prototype.call=async function(worker,office,input){
 const id=randomUUID();appendFileSync(path.join(q,'worker-request-audit.jsonl'),JSON.stringify({id,at:Date.now(),phase:'call',worker,office,input})+'\n');
 try{const result=await originalCall.call(this,worker,office,input);appendFileSync(path.join(q,'worker-request-audit.jsonl'),JSON.stringify({id,at:Date.now(),phase:'result',worker,result})+'\n');return result;}
 catch(error){appendFileSync(path.join(q,'worker-request-audit.jsonl'),JSON.stringify({id,at:Date.now(),phase:'error',worker,error:error instanceof Error?error.message:'error'})+'\n');throw error;}
};
const f={api:async(endpoint:string)=>{const response=await fetch(new URL('/api/v1'+endpoint,config.server),{headers:{Authorization:'token '+readFileSync(config.trackerTokenFile,'utf8').trim()},redirect:'error'});if(!response.ok)throw Error('Provider evidence unavailable');return response.json();},full:config.offices[0].repository};
try{
 app=await startServer(cfg,{backgroundPlugins:false});const floor=app.floors().find((f:any)=>f.id===office);if(!floor)throw Error('Pilot floor absent');
 adapter=startAdapter({socket:path.join(cfg.dataDir,'request-gateway/requests.sock'),port:53212});await new Promise<void>(r=>adapter.once('listening',r));
 status('external-ready',{office,instance,resumed:true});
 while(!existsSync(path.join(q,'external-tests-done.json'))){if(interrupted)throw Error('External test interrupted');await new Promise(r=>setTimeout(r,500));}
 status('starting-workers',{ids});for(const id of ids){if(!floor.workers.get(id)?.paused)continue;const error=floor.workers.resume(id);if(error)throw Error(error);}
 let ready=false;for(let i=0;i<240&&!interrupted;i++){const rows=floor.workers.list();status('starting-workers',{workers:rows.map((w:any)=>({id:w.id,name:w.name,status:w.status,paused:w.paused,session:w.sessionId??null}))});if(rows.every((w:any)=>['idle','done','working'].includes(w.status)&&!w.paused)){ready=true;break;}await new Promise(r=>setTimeout(r,1000));}
 if(!ready)throw Error('Real workers did not reach ready state');
 const inspect=JSON.parse(await docker(['inspect',...ids.map(id=>'aop-codex-'+id)]));
 write(path.join(q,'real-container-inspection.json'),inspect.map((c:any)=>({id:c.Id,worker:c.Config.Labels['io.agentoffice.worker'],readOnly:c.HostConfig.ReadonlyRootfs,privileged:c.HostConfig.Privileged,controlled:c.Config.Env.includes('AGENT_OFFICE_CONTROLLED_REQUESTS=1'),mounts:c.Mounts.map((m:any)=>({destination:m.Destination,rw:m.RW})),image:c.Image})));
 if(inspect.some((c:any)=>!c.HostConfig.ReadonlyRootfs||c.HostConfig.Privileged||!c.Config.Env.includes('AGENT_OFFICE_CONTROLLED_REQUESTS=1')))throw Error('Container isolation not verified');
 client=new Client({name:'real-pilot-controller',version:'1'},{capabilities:{}});await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:53212/mcp'),{requestInit:{headers:{Authorization:'Bearer '+grant.token,'X-AOP-Instance':instance,'X-AOP-Contract':'1'}}}));
 const received=JSON.parse(readFileSync(path.join(q,'external-tests-done.json'),'utf8'));write(path.join(q,'real-receipt.json'),received);
 store=new RequestStore(path.join(cfg.dataDir,'requests/operations.sqlite3'),instance,true);
 status('running',{request:received.request});let completed=false;
 for(let i=0;i<2400&&!interrupted;i++){
  const row=store.get(received.request),workers=floor.workers.list().map((w:any)=>({id:w.id,name:w.name,status:w.status,session:w.sessionId??null,activity:w.activity??null}));
  status('running',{request:received.request,execution:row?.execution,sequence:row?.sequence,attempt:row?.attempt,approvals:row?.approvals.length,pr:row?.pr??null,anomaly:row?.anomaly??null,blocked:row?.blocked??null,workers});
  if(row?.issue?.state==='closed'&&row?.delivery){write(path.join(q,'real-final-row.json'),row);completed=true;break;}
  if(existsSync(path.join(q,'STOP-REAL-TEST')))break;
  await new Promise(r=>setTimeout(r,1000));
 }
 if(!completed)throw Error('Real chain not completed');
 // Business completion and the chief's final response are separate observations.
 let chiefFinished=false;
 for(let n=0;n<120;n++){const w=floor.workers.get(ids[0]);if(w?.status==='done'){chiefFinished=true;break;}await new Promise(r=>setTimeout(r,1000));}
 if(!chiefFinished)throw Error('Chief final turn not completed; transcript retained for diagnosis');
 const chief=floor.workers.get(ids[0]),sessions=path.join(process.env.AGENT_OFFICE_CODEX_RUNTIME!,'workers',ids[0],'home/.codex/sessions');
 const transcript=readdirSync(sessions,{recursive:true}).map(n=>path.join(sessions,String(n))).filter(n=>n.endsWith('.jsonl')).find(n=>{
   const first=JSON.parse(readFileSync(n,'utf8').split('\n').find(Boolean)!);return first.type==='session_meta'&&first.payload.id===chief?.sessionId;
 });
 if(!transcript)throw Error('Chief transcript not found');copyFileSync(transcript,path.join(q,'chief-full-transcript.jsonl'));
 const turns=readFileSync(transcript,'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));
 const calls=turns.filter(r=>r.type==='response_item'&&['custom_tool_call','function_call'].includes(r.payload?.type)).map(r=>r.payload.input??r.payload.arguments??'');
 const finalAnswer=turns.filter(r=>r.type==='response_item'&&r.payload?.type==='message'&&r.payload.role==='assistant').at(-1);
 write(path.join(q,'chief-transcript-evidence.json'),{session:chief?.sessionId,calls: calls.filter(s=>/operation\s*:\s*["'](?:merge|deliver|complete)["']/.test(s)),final:finalAnswer?.payload,turnFinished:true});
 const final=store.get(received.request)!;const remoteIssue=await f.api('/repos/'+f.full+'/issues/'+final.issue!.number);const rejected=await f.api('/repos/'+f.full+'/pulls?state=all');
 write(path.join(q,'real-provider-evidence.json'),{issue:{id:remoteIssue.id,state:remoteIssue.state},pulls:rejected.map((p:any)=>({number:p.number,state:p.state,merged:p.merged,sha:p.head.sha})),delivery:final.delivery});
 status('done',{request:final.id,delivery:final.delivery});
}catch(e){status('failed',{error:e instanceof Error?e.message:'Unknown error'});process.exitCode=1;}
finally{await client?.close().catch(()=>{});if(adapter)await new Promise<void>(r=>adapter.close(()=>r()));store?.close();await app?.shutdown();setTimeout(()=>process.exit(process.exitCode??0),1500).unref();}
