import {readFileSync,writeFileSync} from 'node:fs';import path from 'node:path';
import {execFile}from 'node:child_process';import{promisify}from 'node:util';
import {loadConfig}from '../../src/server/config.js';import{startServer}from '../../src/server/server.js';
import{AgentRegistry}from '../../src/server/agent-registry.js';import{docker}from '../../src/server/workers/docker.js';
import{controlledRequestsActive}from '../../src/server/requests/guards.js';
const q=process.env.AOP_REAL_QA_ROOT;if(q!=='/var/lib/agent-office-palace/mcp-qa-20261203')throw Error('Explicit QA required');
const meta=JSON.parse(readFileSync(path.join(q,'real-pilot-public.json'),'utf8'));
process.env.AGENT_OFFICE_REQUESTS_CONFIG=path.join(q,'pilot-private/configuration.json');
const cfg=loadConfig(['--home',path.join(q,'pilot-home'),'--host','127.0.0.1','--port','53213','--agent','codex','--no-open','--max-workers','12']);
const save=(state:string,data:object={})=>writeFileSync(path.join(q,'real-restart-status.json'),JSON.stringify({state,...data}));
const sleep=(n:number)=>new Promise(r=>setTimeout(r,n));let app:any;
async function ready(a:any){const f=a.floors().find((f:any)=>f.id===meta.office);for(let n=0;n<180;n++){if(f.workers.list().every((w:any)=>['idle','done'].includes(w.status)&&!w.paused))return f;await sleep(1000);}throw Error('Workers not ready after controlled restart');}
async function ids(){const rows=JSON.parse(await docker(['inspect',...meta.ids.map((id:string)=>'aop-codex-'+id)]));if(rows.some((c:any)=>!c.Config.Env.includes('AGENT_OFFICE_CONTROLLED_REQUESTS=1')))throw Error('Legacy container catalog');return rows.map((c:any)=>({worker:c.Config.Labels['io.agentoffice.worker'],container:c.Id}));}
try{
 save('starting');const registry=new AgentRegistry(cfg.dataDir,meta.office),saved=registry.load();registry.save(saved.map(s=>({...s,paused:true})));
 app=await startServer(cfg,{backgroundPlugins:false});let floor=app.floors().find((f:any)=>f.id===meta.office);
 for(const id of meta.ids){const e=floor.workers.resume(id);if(e)throw Error(e);}await ready(app);const before=await ids();
 await promisify(execFile)('python3',[path.join(q,'external-client.py')],{timeout:240000});
 const clientRows=readFileSync(path.join(q,'external-client.jsonl'),'utf8').trim().split('\n').map(l=>JSON.parse(l));
 const clientTools=clientRows.filter(r=>r.type==='item.completed').map(r=>r.item).filter(i=>i?.type==='mcp_tool_call');
 if(clientTools.length<5||clientTools.some(i=>i.status!=='completed'||i.error))throw Error('Real Codex TLS MCP not verified');
 await app.shutdown(true);app=undefined;for(let n=0;n<100&&controlledRequestsActive();n++)await sleep(200);if(controlledRequestsActive())throw Error('First backend not drained');
 const snapshots=JSON.parse(readFileSync(path.join(q,'pilot-workspace/.agent-office/workers.json'),'utf8'));const savedPtys=snapshots.filter((s:any)=>s.pty?.id).length;
 save('restarting',{before,savedPtys});if(savedPtys!==10)throw Error('Ten genuine saved PTYs required');
 app=await startServer(cfg,{backgroundPlugins:false});floor=await ready(app);const after=await ids();
 for(const row of before)if(after.find((a:any)=>a.worker===row.worker)?.container===row.container)throw Error('Old compute adopted');
 const code="(async()=>{const m=await import('/office-bridge/office-workers.mjs');const r=await m.handleMcp({jsonrpc:'2.0',id:1,method:'tools/list'},{env:process.env});console.log(JSON.stringify(r.result.tools.map(t=>t.name)));})()";
 const catalog=JSON.parse(await docker(['exec','aop-codex-'+meta.ids[0],'node','-e',code]));if(JSON.stringify(catalog)!==JSON.stringify(['list_workers','tell_worker','office_request']))throw Error('Wrong resumed catalog');
 save('done',{before,after,savedPtys,catalog,workers:floor.workers.list().map((w:any)=>({id:w.id,session:w.sessionId,status:w.status}))});
}catch(e){save('failed',{error:e instanceof Error?e.message:'Unknown error'});process.exitCode=1;}
finally{await app?.shutdown();setTimeout(()=>process.exit(process.exitCode??0),1500).unref();}
