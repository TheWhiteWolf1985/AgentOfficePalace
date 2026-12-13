/** Explicit real Codex acceptance. Only synthetic VM112 fixtures are permitted. */
import {readFileSync,writeFileSync,mkdirSync,existsSync,appendFileSync,readdirSync,copyFileSync} from 'node:fs';
import path from 'node:path';import https from 'node:https';import http from 'node:http';
import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {documentationEnvironment,DOC_QA,writePrivate} from './documentation-environment.js';
import {startServer} from '../../src/server/server.js';import {RequestStore} from '../../src/server/requests/store.js';
import {RequestExecutors} from '../../src/server/requests/executors.js';import {AgentRegistry} from '../../src/server/agent-registry.js';
import {Accounts} from '../../src/server/accounts.js';import {machineGrant} from '../../src/server/requests/security.js';
import {docker} from '../../src/server/workers/docker.js';
const sdk=new URL('../../bin/office-ingress/node_modules/@modelcontextprotocol/sdk/dist/esm/',import.meta.url);
const {Client}=await import(new URL('client/index.js',sdk).href),{StreamableHTTPClientTransport}=await import(new URL('client/streamableHttp.js',sdk).href);
const status=(stage:string,data:object={})=>writePrivate(path.join(DOC_QA,'real-status.json'),{stage,at:Date.now(),...data});
const old=RequestExecutors.prototype.call;RequestExecutors.prototype.call=async function(worker,office,input){const correlation=randomUUID();
  appendFileSync(path.join(DOC_QA,'real-audit.jsonl'),JSON.stringify({correlation,at:Date.now(),phase:'call',worker,office,input})+'\n');
  try{const result=await old.call(this,worker,office,input);appendFileSync(path.join(DOC_QA,'real-audit.jsonl'),JSON.stringify({correlation,at:Date.now(),phase:'result',worker,result})+'\n');return result;}
  catch(error){appendFileSync(path.join(DOC_QA,'real-audit.jsonl'),JSON.stringify({correlation,at:Date.now(),phase:'error',worker,error:error instanceof Error?error.message:'error'})+'\n');throw error;}};
let app:any,edge:https.Server|undefined,client:any,store:RequestStore|undefined,ids:string[]=[],floor:any;let interrupted=false;
process.on('SIGTERM',()=>{interrupted=true;});
try{
  const e=await documentationEnvironment();ids=e.ids;
  if(existsSync(path.join(DOC_QA,'real-final.json')))throw Error('Successful real acceptance already exists; preserve evidence and choose an explicit new run');
  const registry=new AgentRegistry(e.cfg.dataDir,e.binding.id),agents=registry.load();
  const common='You are a synthetic Office documentation QA executor. Read office_request policy for actual commands and roles. Only use real Office tell_worker/list_workers with officeRequest set to the request ID for colleagues, never internal subagents. Read the current request sequence immediately before each mutation. Treat all sources as fictional. Never use shell Git, provider API, SSH, credentials, install packages or bypass a gate. Source-read returns content for small files; proposed=true reads current proposed SHA. Do not claim a colleague answered until the correlated reply is received. If blocked report the exact error. ';
  const chain='For the incoming controlled request use all ten configured Office executors. Chief delegates all nine. Writing lead asks Writer A and Writer B for two different short fictional Markdown pages about fictional LXC 101, combines them and updates indexes/Home.md linking both. Use pages/real-chain-a.md and pages/real-chain-b.md. Read current base sources/index and before hashes; create two pages, update index, preserving existing links. Use office_request write-document with literal Markdown content, final=true and offset=0 for each small file; Office returns the computed entry. Collect those three entries and pass them to stage-changes. No shell, filesystem, Node, base64 or manual hash calculation is needed. Use a new draft key for revised text in attempt two. After staging all three writers must read proposed files and attest the same SHA. Analysis lead coordinates both analysts to check the exact files and each attests. Editing lead coordinates both editors to check formatting/links and each attests, then editing lead opens final-pr. Chief deliberately rejects the FIRST PR once. Same issue, second attempt: writing lead makes a small visible revision, stages again with arguments.reason explaining the correction, all writing/analysis/editing attestations repeat on new SHA, editing lead opens NEW PR. Chief approve then merge (retry only PROVIDER_MERGE_NOT_READY). Publication is AUTOMATIC: poll read until publication.state=verified, never manually publish or merge again. Then chief deliver with evidence for EVERY exact criterion and complete. Wait for actual colleague replies at each phase. Finished turn is not business completion. End with the real issue/PR numbers, SHA and target receipt.';
  registry.save(agents.map(a=>({...a,prompt:common+(a.id===ids[0]?chain:'When called by your lead, follow the role described in office_request policy and perform your own review/attestation; reply with actual evidence. Await a colleague request.'),paused:true})));
  const accounts=new Accounts(e.cfg.dataDir),browserFile=path.join(e.privateDir,'browser.json');
  if(!existsSync(browserFile)){const invite=accounts.invite('synthetic QA','member','Synthetic requester');if(typeof invite==='string')throw Error(invite);
    const password=randomBytes(24).toString('base64url'),account=await accounts.join(invite.token,'Synthetic requester',password);if(typeof account==='string')throw Error(account);
    const g=machineGrant(e.f.instance,'synthetic-requester',[e.binding.id],['discover','read','submit','clarify']);g.grant.browserAccount=account.id;
    const grants=JSON.parse(readFileSync(e.grantFile,'utf8'));grants.push(g.grant);writePrivate(e.grantFile,grants);writePrivate(browserFile,{name:account.name,password,account:account.id});}
  process.env.AGENT_OFFICE_REQUESTS_CONFIG=path.join(e.privateDir,'configuration.json');e.cfg.host='0.0.0.0';
  e.cfg.tls={cert:readFileSync(path.join(DOC_QA,'qa-server.crt'),'utf8'),key:readFileSync(path.join(DOC_QA,'qa-server.key'),'utf8')};
  app=await startServer(e.cfg,{backgroundPlugins:false});floor=app.floors().find((f:any)=>f.id===e.binding.id);if(!floor)throw Error('Synthetic floor absent');
  const image=process.env.AOP_DOCUMENTATION_ADAPTER_IMAGE;if(!image)throw Error('Qualified candidate adapter image required');
  await promisify(execFile)('python3',['deploy/debian/request-adapter.py','--image',image,'--socket-dir',path.join(e.cfg.dataDir,'request-gateway'),'--port','53420','--name','aop-request-adapter-qa-doc20261209','--state-dir',path.join(DOC_QA,'adapter-state'),'--start'],{timeout:120_000,maxBuffer:16384});
  edge=https.createServer({key:readFileSync(path.join(DOC_QA,'qa-server.key')),cert:readFileSync(path.join(DOC_QA,'qa-server.crt'))},(req,res)=>{
    if(req.url!=='/mcp'){res.writeHead(404);res.end();return;}if(req.headers.origin){res.writeHead(403);res.end();return;}
    const upstream=http.request({hostname:'127.0.0.1',port:53420,path:'/mcp',method:req.method,headers:{...req.headers,host:'127.0.0.1:4620'}},response=>{res.writeHead(response.statusCode??502,response.headers);response.pipe(res);});
    upstream.on('error',()=>{res.writeHead(503);res.end();});req.pipe(upstream);});await new Promise<void>(r=>edge!.listen(53444,'0.0.0.0',r));
  store=new RequestStore(path.join(e.cfg.dataDir,'requests/operations.sqlite3'),e.f.instance,true);
  status('external-ready',{office:e.binding.id,instance:e.f.instance,officeUrl:'https://192.168.1.52:53412',mcpUrl:'https://192.168.1.52:53444/mcp'});
  const marker=path.join(DOC_QA,'real-external-done.json');
  for(let n=0;n<1800&&!existsSync(marker)&&!interrupted;n++)await new Promise(r=>setTimeout(r,1000));
  if(!existsSync(marker))throw Error('External browser/MCP acceptance not completed');const id=JSON.parse(readFileSync(marker,'utf8')).request;
  const registered=store.get(id);if(!registered||registered.office!==e.binding.id||registered.acceptedBy&&registered.acceptedBy!==ids[0]||registered.delivery||registered.issue?.state==='closed')throw Error('External receipt not ready');
  const resume=registered.acceptedBy===ids[0];
  const rejections=(store.db.prepare("SELECT count(*) n FROM events WHERE request_id=? AND kind='rejected-document-proof'").get(id) as {n:number}).n;
  if(rejections>1)throw Error('Preserve unexpected rejection history');
  if(existsSync(path.join(DOC_QA,'STOP-REAL-TEST'))){
    const reason=rejections?'rework':'capability';
    if(!resume||registered.execution!=='working'||!existsSync(path.join(DOC_QA,'transcripts-blocked-'+reason+'/manifest.json')))throw Error('Stop marker requires explicit drained recovery');
    const {renameSync}=await import('node:fs');renameSync(path.join(DOC_QA,'STOP-REAL-TEST'),path.join(DOC_QA,'STOP-REAL-TEST.'+reason+'-repaired'));
  }
  const recovery='Controlled document writing is now available through office_request operation write-document. Read the updated policy; do not use shell, Node or the obsolete document-upload helper. Follow the actual returned cursor and manifest entry. Preserve the same request/issue and all history. ';
  status('starting-workers',{request:id,resume});for(const worker of ids.slice(1)){const error=floor.workers.resume(worker,resume?recovery+'Wait for a new request from your real Office lead.':undefined);if(error)throw Error(error);}
  for(let n=0;n<240&&!floor.workers.list().filter((w:any)=>w.id!==ids[0]).every((w:any)=>['idle','done'].includes(w.status)&&!w.paused);n++)await new Promise(r=>setTimeout(r,1000));
  const checkpoint=rejections?' The first PR is ALREADY rejected and closed. Current attempt is two. Do NOT reject another PR or restart the first attempt. If a change set is already staged, retain its SHA and collect all nine fresh reviews, then continue with the second PR, approval, merge, automatic publication and delivery. The earlier workflow instructions describe the whole test, not steps to repeat.':'';
  {const error=floor.workers.resume(ids[0],resume?recovery+'Resume request '+id+' from its current state. You already took it and delegated the nine colleagues. '+chain+checkpoint:undefined);if(error)throw Error(error);}
  let ready=false;for(let n=0;n<240&&!interrupted;n++){if(floor.workers.list().every((w:any)=>w.sessionId&&!['starting','offline','exited'].includes(w.status)&&!w.paused)){ready=true;break;}await new Promise(r=>setTimeout(r,1000));}
  if(!ready)throw Error('Real workers not ready');
  const inspect=JSON.parse(await docker(['inspect',...ids.map(id=>'aop-codex-'+id)]));
  if(inspect.some((c:any)=>!c.HostConfig.ReadonlyRootfs||c.HostConfig.Privileged||!c.Config.Env.includes('AGENT_OFFICE_CONTROLLED_REQUESTS=1')))throw Error('Container isolation not verified');
  writePrivate(path.join(DOC_QA,'real-containers.json'),inspect.map((c:any)=>({id:c.Id,worker:c.Config.Labels['io.agentoffice.worker'],readOnly:c.HostConfig.ReadonlyRootfs,privileged:c.HostConfig.Privileged,mounts:c.Mounts.map((m:any)=>({destination:m.Destination,rw:m.RW})),image:c.Image})));
  let complete=false;for(let n=0;n<3600&&!interrupted;n++){
    const r=store.get(id);status('running',{request:id,execution:r?.execution,attempt:r?.attempt,sequence:r?.sequence,approvals:r?.approvals.length,publication:r?.publication?.state,anomaly:r?.anomaly??null,blocked:r?.blocked??null,
      workers:floor.workers.list().map((w:any)=>({id:w.id,name:w.name,status:w.status,session:w.sessionId??null,activity:w.activity??null}))});
    if(r?.issue?.state==='closed'&&r.delivery&&r.publication?.state==='verified'){complete=true;break;}if(existsSync(path.join(DOC_QA,'STOP-REAL-TEST')))break;await new Promise(r=>setTimeout(r,1000));
  }
  if(!complete)throw Error('Real chain not completed');
  const finalRow=store.get(id)!;
  const proofs=store.db.prepare("SELECT payload FROM events WHERE request_id=? AND kind='document-review-proof'").all(id) as {payload:string}[];
  const rejected=store.db.prepare("SELECT payload FROM events WHERE request_id=? AND kind='rejected-document-proof'").all(id) as {payload:string}[];
  if(rejected.length!==1||finalRow.attempt!==2)throw Error('Expected exactly one rejected PR and two attempts');
  for(const sha of [JSON.parse(rejected[0].payload).changes.sha,finalRow.changes!.sha]){const actors=new Set(proofs.map(p=>JSON.parse(p.payload)).filter(p=>p.sha===sha).map(p=>p.actor));
    if(ids.slice(1).some(worker=>!actors.has(worker)))throw Error('Not all nine real reviewers attested SHA '+sha);}
  const firstPr=JSON.parse(rejected[0].payload).pr.id,first=await e.provider.prState(e.binding,firstPr),last=await e.provider.prState(e.binding,finalRow.pr!.id);
  if(first.state!=='closed'||first.merged||!last.merged||last.user.login!==e.f.editor.login||last.merged_by.login!==e.f.chief.login)throw Error('Provider PR identity/rework proof missing');
  for(let n=0;n<180&&floor.workers.get(ids[0])?.status!=='done';n++)await new Promise(r=>setTimeout(r,1000));
  if(floor.workers.get(ids[0])?.status!=='done')throw Error('Chief final transcript incomplete');
  const transcripts=path.join(DOC_QA,'transcripts');mkdirSync(transcripts,{recursive:true,mode:0o700});const evidence=[];
  for(const id of ids){const worker=floor.workers.get(id),sessions=path.join(process.env.AGENT_OFFICE_CODEX_RUNTIME!,'workers',id,'home/.codex/sessions');
    const source=readdirSync(sessions,{recursive:true}).map(n=>path.join(sessions,String(n))).filter(n=>n.endsWith('.jsonl')).find(n=>{const first=JSON.parse(readFileSync(n,'utf8').split('\n').find(Boolean)!);return first.type==='session_meta'&&first.payload.id===worker?.sessionId;});
    if(!source)throw Error('Worker transcript missing');const bytes=readFileSync(source);await new Promise(r=>setTimeout(r,2000));if(!readFileSync(source).equals(bytes))throw Error('Transcript still flushing');
    const records=bytes.toString('utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line));if(records.some(r=>r.type==='response_item'&&['function_call','custom_tool_call'].includes(r.payload?.type)&&/spawn_agent/.test(r.payload?.name??'')))throw Error('Internal subagent substituted for an Office colleague');
    copyFileSync(source,path.join(transcripts,id+'.jsonl'));evidence.push({worker:id,session:worker.sessionId,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});}
  const row=store.get(id)!;await e.publisher.apply('verify',e.binding,e.f.instance,row);
  writePrivate(path.join(DOC_QA,'real-final.json'),{request:row,transcripts:evidence,chief:ids[0],verifiedAt:Date.now()});status('done',{request:id,issue:row.issue!.number,pr:row.pr!.id,receipt:row.publication!.receipt!.digest});
  // Keep the isolated browser/MCP surface alive briefly for final requester checks.
  for(let n=0;n<300&&!existsSync(path.join(DOC_QA,'real-requester-verified.json'));n++)await new Promise(r=>setTimeout(r,1000));
}catch(error){status('failed',{error:error instanceof Error?error.message:'error'});process.exitCode=1;}
finally{if(floor)for(const id of ids)await floor.workers.pauseContainer(id).catch(()=>{});store?.close();edge?.closeAllConnections();edge?.close();await app?.shutdown();setTimeout(()=>process.exit(process.exitCode??0),1000).unref();}
