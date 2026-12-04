import{readFileSync,writeFileSync,openSync,closeSync}from'node:fs';import{spawn}from'node:child_process';import{connect}from'node:net';import path from'node:path';
import{AgentRegistry}from'../../src/server/agent-registry.js';import{privateGit}from'../../src/server/requests/fence.js';
const q=process.env.AOP_REAL_QA_ROOT;if(q!=='/var/lib/agent-office-palace/mcp-qa-20261203')throw Error('Explicit QA required');
const m=JSON.parse(readFileSync(path.join(q,'real-pilot-public.json'),'utf8')),configFile=path.join(q,'pilot-private/configuration.json'),c=JSON.parse(readFileSync(configFile,'utf8')),b=c.offices[0];
const save=(state:string,data:object={})=>writeFileSync(path.join(q,'real-cli-stop-status.json'),JSON.stringify({state,...data}));
const sleep=(n:number)=>new Promise(r=>setTimeout(r,n));let child:ReturnType<typeof spawn>|undefined;
try{
 const agents=new AgentRegistry(m.dataDir,m.office);const rows=agents.load();agents.save(rows.map(s=>({...s,paused:true})));
 const log=openSync(path.join(q,'real-cli.log'),'w',0o600);child=spawn(process.execPath,['--import','tsx','--import=#tests/css','src/server/cli.ts','--home',path.join(q,'pilot-home'),'--host','127.0.0.1','--port','53213','--agent','codex','--no-open'],{cwd:path.join(q,'source'),env:{...process.env,AGENT_OFFICE_REQUESTS_CONFIG:configFile},stdio:['ignore',log,log]});closeSync(log);save('starting',{pid:child.pid});
 let exitCode:number|null|undefined;const exit=new Promise<number|null>(resolve=>child!.once('exit',code=>{exitCode=code;resolve(code);}));
 let ready=false;for(let n=0;n<100;n++){if(exitCode!==undefined)throw Error('CLI exited before readiness');ready=await new Promise<boolean>(r=>{const s=connect(53213,'127.0.0.1');s.once('connect',()=>{s.destroy();r(true);});s.once('error',()=>r(false));});if(ready)break;await sleep(100);}if(!ready)throw Error('CLI not ready');await sleep(300);
 const started=Date.now();child.kill('SIGTERM');const code=await Promise.race([exit,sleep(35000).then(()=>{throw Error('CLI shutdown timeout');})]);if(code!==0)throw Error('CLI failed to drain');
 const d=path.join(m.dataDir,'requests/owner.git'),identity={server:c.server,repository:b.repository,login:c.controllerLogin,token:()=>readFileSync(c.trackerTokenFile,'utf8').trim(),ca:c.caFile};await privateGit(d,identity,['fetch','--no-tags','--depth=1',new URL(b.repository+'.git',c.server).href,'refs/heads/aop-control']);const lease=JSON.parse(await privateGit(d,identity,['show','FETCH_HEAD:lease.json']));if(lease.holder!==null)throw Error('CLI exited before provider release');
 save('done',{exit:code,shutdownMs:Date.now()-started,holderReleased:true,generation:lease.generation});
}catch(e){save('failed',{error:e instanceof Error?e.message:'Unknown error'});process.exitCode=1;child?.kill('SIGTERM');}
