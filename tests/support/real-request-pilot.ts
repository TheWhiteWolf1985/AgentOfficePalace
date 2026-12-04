/** Explicit real-agent pilot. Only the dedicated VM112 QA launcher supplies this environment. */
import {readFileSync,writeFileSync,mkdirSync,existsSync,copyFileSync,readdirSync,appendFileSync} from 'node:fs';
import path from 'node:path';import {execFileSync} from 'node:child_process';
import {randomUUID,randomBytes} from 'node:crypto';
import {forgejoRequestFixture} from './forgejo-request-fixture.js';
import {FloorRegistry} from '../../src/server/floor-registry.js';
import {AgentRegistry} from '../../src/server/agent-registry.js';
import {loadConfig} from '../../src/server/config.js';
import {startServer} from '../../src/server/server.js';
import {ForgejoFence} from '../../src/server/requests/fence.js';
import {documentationPolicy,policyHash} from '../../src/server/requests/policy.js';
import {machineGrant} from '../../src/server/requests/security.js';
import {RequestStore} from '../../src/server/requests/store.js';
import {docker} from '../../src/server/workers/docker.js';
import {RequestExecutors} from '../../src/server/requests/executors.js';
const q=process.env.AOP_REAL_QA_ROOT!;if(q!=='/var/lib/agent-office-palace/mcp-qa-20261203'||!process.env.AOP_REQUEST_TEST_FORGEJO_ADMIN)throw Error('Explicit isolated pilot required');
const status=(state:string,data:object={})=>writeFileSync(path.join(q,'real-pilot-status.json'),JSON.stringify({state,at:Date.now(),...data}));
const write=(f:string,value:unknown)=>writeFileSync(f,typeof value==='string'?value:JSON.stringify(value),{mode:0o600});
const originalCall=RequestExecutors.prototype.call;
RequestExecutors.prototype.call=async function(worker,office,input){
 const id=randomUUID();appendFileSync(path.join(q,'worker-request-audit.jsonl'),JSON.stringify({id,at:Date.now(),phase:'call',worker,office,input})+'\n');
 try{const result=await originalCall.call(this,worker,office,input);appendFileSync(path.join(q,'worker-request-audit.jsonl'),JSON.stringify({id,at:Date.now(),phase:'result',worker,result})+'\n');return result;}
 catch(error){appendFileSync(path.join(q,'worker-request-audit.jsonl'),JSON.stringify({id,at:Date.now(),phase:'error',worker,error:error instanceof Error?error.message:'error'})+'\n');throw error;}
};
const sdk=new URL('../../bin/office-ingress/node_modules/@modelcontextprotocol/sdk/dist/esm/',import.meta.url);
const {Client}=await import(new URL('client/index.js',sdk).href);const{StreamableHTTPClientTransport}=await import(new URL('client/streamableHttp.js',sdk).href);
const {startAdapter}=await import('../../bin/office-ingress/server.mjs');
let app:any,adapter:any,client:any,store:RequestStore|undefined;let fixture:any;let interrupted=false;
process.on('SIGTERM',()=>{interrupted=true;});
try{
 status('provisioning');fixture=await forgejoRequestFixture();const f=fixture,office='mcp-real-pilot',instance=randomUUID(),roles=['chief','writer','writer','writer','analyst','analyst','analyst','editor','editor','editor'] as const;
 const ids=roles.map(()=>randomBytes(6).toString('hex')),people=roles.map((role,i)=>({id:ids[i],office,role}));
 const work=path.join(q,'pilot-workspace');mkdirSync(work,{recursive:true});mkdirSync(path.join(work,'.agent-office'),{recursive:true});execFileSync('git',['init','-q',work]);execFileSync('git',['-C',work,'-c','user.name=Synthetic','-c','user.email=synthetic@office.invalid','commit','--allow-empty','-qm','Synthetic pilot']);
 const cfg=loadConfig(['--home',path.join(q,'pilot-home'),'--projects',path.join(q,'projects'),'--host','127.0.0.1','--port','53213','--agent','codex','--password',randomBytes(24).toString('hex'),'--no-open','--max-workers','12']);
 const floors=new FloorRegistry(cfg.dataDir);floors.read();floors.write([{id:office,name:'Synthetic documentation pilot',dir:work,repo:f.full,forgejoId:f.repo.id,palette:0,addedBy:'Pilot',addedAt:Date.now()}]);
 const agents=new AgentRegistry(cfg.dataDir,office);agents.load();agents.save(ids.map((id,i)=>({id,name:'Pilot '+['Chief','Writing lead','Writer A','Writer B','Analysis lead','Analyst A','Analyst B','Editing lead','Editor A','Editor B'][i],deskId:i?'desk-'+i:'chief-desk',kind:'agent',provider:'codex',runtime:'docker',sharedCodexLogin:true,paused:true,assignment:{role:i?'operator':'chief',tenure:'temporary'},owner:'synthetic-pilot',createdBy:'Pilot',createdAt:Date.now()+i,color:'#118ab2',status:'offline',acked:true,cols:120,rows:35,viewers:[],viewerIds:[],midTurn:false,model:'gpt-6.1-terra',effort:'low'})));
 const policy=documentationPolicy();policy.guidance+=' Pilot exercise: use all ten configured Office executors. The chief delegates to all nine before requesting work. The three writers form a writing lead and two authors; the first writer in the executors list is the lead. Likewise the first analyst and first editor are their leads. The chief asks the writing lead to gather drafts from the other two real Office writers and combine/stage a short fictional Markdown document about a fictional LXC 101. Then the analysis lead coordinates the other two analysts; all three read the exact artifact with includeArtifact and attest findings individually. Then the editing lead coordinates both editors; all three read and attest individually. Use real tell_worker with officeRequest and poll the returned requestId with list_workers until the answer arrives; never substitute internal subagents. After the first final PR, the chief deliberately rejects it once to exercise rework. Keep the same issue, ask the writers for a revised artifact and renew all six analyst/editor attestations before the second PR. Finally merge, deliver evidence for each exact criterion and complete. Leads report actual results to the chief. Do not invent completion if blocked.';
 const binding={id:office,name:'Synthetic documentation',chief:ids[0],provider:'forgejo',server:f.server,repositoryId:f.repo.id,repository:f.full,owner:{instance,generation:1},policy};
 const privateDir=path.join(q,'pilot-private');mkdirSync(privateDir,{mode:0o700});
 const grant=machineGrant(instance,'synthetic-requester',[office],['discover','read','submit','clarify']);
 const cliGrant=machineGrant(instance,'external-cli-requester',[office],['discover','read','submit','clarify']);
 const legacy=await f.api('/repos/'+f.full+'/issues','POST',{title:'Fictional existing request for external client link test',body:'Synthetic tracker issue; no real documentation.'},f.ownerAuth);
 cliGrant.grant.linkableIssues={[office]:[legacy.number]};
 write(path.join(privateDir,'grants.json'),[grant.grant,cliGrant.grant]);write(path.join(privateDir,'executors.json'),people);write(path.join(privateDir,'tracker-token'),f.controllerToken);write(path.join(privateDir,'audit-token'),f.auditToken);
 const config={version:1,mode:'controlled',instance,server:f.server,offices:[binding],grantsFile:path.join(privateDir,'grants.json'),executionFile:path.join(privateDir,'executors.json'),trackerTokenFile:path.join(privateDir,'tracker-token'),auditTokenFile:path.join(privateDir,'audit-token'),controllerLogin:f.controller.login,administrativeOwner:f.owner.login,caFile:path.join(q,'qa.crt')};
 write(path.join(privateDir,'configuration.json'),config);process.env.AGENT_OFFICE_REQUESTS_CONFIG=path.join(privateDir,'configuration.json');
 const fence=new ForgejoFence(path.join(cfg.dataDir,'requests','owner.git'),{server:f.server,repository:f.full,login:f.controller.login,token:()=>f.controllerToken,ca:path.join(q,'qa.crt')},instance,f.repo.id,1);await fence.provision();await f.protect(f.controller.login);
 write(path.join(q,'real-pilot-public.json'),{office,instance,repository:f.full,repositoryId:f.repo.id,ids,people,dataDir:cfg.dataDir});
 app=await startServer(cfg,{backgroundPlugins:false});const floor=app.floors().find((f:any)=>f.id===office);if(!floor)throw Error('Pilot floor absent');
 adapter=startAdapter({socket:path.join(cfg.dataDir,'request-gateway/requests.sock'),port:53212});await new Promise<void>(r=>adapter.once('listening',r));
 const input={office,title:'Fictional LXC 101 documentation — ten real Office agents',criteria:['valid Markdown','fiction explicitly declared','all ten configured Office executors participate'],key:'real-ten-agent-pilot',policyHash:policyHash(policy)};
 if(process.env.AOP_REAL_EXTERNAL_START==='1'){
   const error=floor.workers.resume(ids[0]);if(error)throw Error(error);
   let authenticated=false;
   for(let n=0;n<180;n++){const w=floor.workers.get(ids[0]);if(w&&['idle','done'].includes(w.status)){authenticated=true;break;}await new Promise(r=>setTimeout(r,1000));}
   if(!authenticated)throw Error('Shared CLI authentication not ready');
   copyFileSync(path.join(process.env.AGENT_OFFICE_CODEX_RUNTIME!,'workers',ids[0],'home/.codex/auth.json'),path.join(privateDir,'cli-auth.json'));
   await floor.workers.pauseContainer(ids[0]);
   write(path.join(privateDir,'desktop-requester.json'),{instance,token:grant.token});write(path.join(privateDir,'cli-requester.json'),{instance,token:cliGrant.token});
   write(path.join(q,'external-test-contract.json'),{input,linkIssue:legacy.number,office,instance,cliGrant:cliGrant.grant.id});status('external-ready',{office,instance});
   for(let n=0;n<7200&&!existsSync(path.join(q,'external-tests-done.json'));n++){if(interrupted)throw Error('External test interrupted');await new Promise(r=>setTimeout(r,1000));}
   if(!existsSync(path.join(q,'external-tests-done.json')))throw Error('External client tests not completed');
 }
 status('starting-workers',{ids});for(const id of ids){const error=floor.workers.resume(id);if(error)throw Error(error);}
 let ready=false;for(let i=0;i<240&&!interrupted;i++){const rows=floor.workers.list();status('starting-workers',{workers:rows.map((w:any)=>({id:w.id,name:w.name,status:w.status,paused:w.paused,session:w.sessionId??null}))});if(rows.every((w:any)=>['idle','done'].includes(w.status)&&!w.paused)){ready=true;break;}await new Promise(r=>setTimeout(r,1000));}
 if(!ready)throw Error('Real workers did not reach ready state');
 const inspect=JSON.parse(await docker(['inspect',...ids.map(id=>'aop-codex-'+id)]));
 write(path.join(q,'real-container-inspection.json'),inspect.map((c:any)=>({id:c.Id,worker:c.Config.Labels['io.agentoffice.worker'],readOnly:c.HostConfig.ReadonlyRootfs,privileged:c.HostConfig.Privileged,controlled:c.Config.Env.includes('AGENT_OFFICE_CONTROLLED_REQUESTS=1'),mounts:c.Mounts.map((m:any)=>({destination:m.Destination,rw:m.RW})),image:c.Image})));
 if(inspect.some((c:any)=>!c.HostConfig.ReadonlyRootfs||c.HostConfig.Privileged||!c.Config.Env.includes('AGENT_OFFICE_CONTROLLED_REQUESTS=1')))throw Error('Container isolation not verified');
 client=new Client({name:'real-pilot-controller',version:'1'},{capabilities:{}});await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:53212/mcp'),{requestInit:{headers:{Authorization:'Bearer '+grant.token,'X-AOP-Instance':instance,'X-AOP-Contract':'1'}}}));
 const received=process.env.AOP_REAL_EXTERNAL_START==='1'?JSON.parse(readFileSync(path.join(q,'external-tests-done.json'),'utf8')):(await client.callTool({name:'office_submit',arguments:input})).structuredContent;write(path.join(q,'real-receipt.json'),received);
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
 if(!transcript)throw Error('Chief transcript not found');
 const stable=readFileSync(transcript);await new Promise(r=>setTimeout(r,2000));if(!readFileSync(transcript).equals(stable))throw Error('Chief transcript still flushing');
 copyFileSync(transcript,path.join(q,'chief-full-transcript.jsonl'));
 const turns=readFileSync(transcript,'utf8').split('\n').filter(Boolean).map(l=>JSON.parse(l));
 const calls=turns.filter(r=>r.type==='response_item'&&['custom_tool_call','function_call'].includes(r.payload?.type)).map(r=>r.payload.input??r.payload.arguments??'');
 const finalAnswer=turns.filter(r=>r.type==='response_item'&&r.payload?.type==='message'&&r.payload.role==='assistant').at(-1);
 write(path.join(q,'chief-transcript-evidence.json'),{session:chief?.sessionId,calls: calls.filter(s=>/operation\s*:\s*["'](?:merge|deliver|complete)["']/.test(s)),final:finalAnswer?.payload,turnFinished:true});
 const completion=(await client.callTool({name:'office_status',arguments:{office,request:received.request}})).structuredContent;
 write(path.join(q,'real-completion-observation.json'),completion);if(completion.completion?.state!=='completed')throw Error('Final completion observation is not explicit');
 const final=store.get(received.request)!;const remoteIssue=await f.api('/repos/'+f.full+'/issues/'+final.issue!.number);const rejected=await f.api('/repos/'+f.full+'/pulls?state=all');
 write(path.join(q,'real-provider-evidence.json'),{issue:{id:remoteIssue.id,state:remoteIssue.state},pulls:rejected.map((p:any)=>({number:p.number,state:p.state,merged:p.merged,sha:p.head.sha})),delivery:final.delivery});
 status('done',{request:final.id,delivery:final.delivery});
}catch(e){status('failed',{error:e instanceof Error?e.message:'Unknown error'});process.exitCode=1;}
finally{await client?.close().catch(()=>{});if(adapter)await new Promise<void>(r=>adapter.close(()=>r()));store?.close();await app?.shutdown();setTimeout(()=>process.exit(process.exitCode??0),1500).unref();}
