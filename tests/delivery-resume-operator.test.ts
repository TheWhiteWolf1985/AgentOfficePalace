import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,chmodSync} from 'node:fs';
import path from 'node:path';import {tmpdir} from 'node:os';import{spawnSync}from'node:child_process';
import {deliveryResumes,DeliveryResumeQueue} from '../src/server/requests/delivery-resume.js';
const id='00000000-0000-4000-8000-000000000001';
function fixture(t:any){const dir=mkdtempSync(path.join(tmpdir(),'aop-resume-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const config=path.join(dir,'configuration.json'),file=path.join(dir,'delivery-resumes.json');
 const body={version:1,mode:'controlled',instance:'synthetic',offices:[{id:'documents',policy:{publication:'verified-git-target'}}],grantsFile:path.join(dir,'unchanged-grants.json')};
 writeFileSync(config,JSON.stringify(body),{mode:0o600});return{dir,file,config,body};}
function cli(config:string,sequence='43',key='stable-resume'){return spawnSync(process.execPath,['bin/office-resume-delivery.mjs','--configuration',config,'--office','documents','--request',id,'--sequence',sequence,'--key',key],{encoding:'utf8'});}
test('operator CLI queues only a private intent, preserves configuration and is replay/conflict safe',t=>{
 const f=fixture(t),first=cli(f.config);assert.equal(first.status,0,first.stderr);assert.equal(JSON.parse(first.stdout).restartRequired,true);
 assert.deepEqual(JSON.parse(readFileSync(f.config,'utf8')),{...f.body,deliveryResumesFile:f.file});
 const repeat=cli(f.config);assert.equal(repeat.status,0,repeat.stderr);assert.equal(JSON.parse(repeat.stdout).replay,true);
 assert.equal(cli(f.config,'44').status,1);assert.equal(deliveryResumes(f.file).length,1);assert.ok(!readFileSync(f.file,'utf8').includes('password'));
 assert.equal(JSON.parse(repeat.stdout).restartRequired,false);
});
test('private operator queue retries a failed callback, remembers successes, and replays after process restart',async t=>{
 const f=fixture(t);assert.equal(cli(f.config).status,0);let calls=0,broken=true;
 const run=async()=>{calls++;if(broken)throw Error('denied');};const queue=new DeliveryResumeQueue(run);
 await assert.rejects(queue.run(f.file),/denied/);broken=false;await queue.run(f.file);await queue.run(f.file);assert.equal(calls,2);
 await new DeliveryResumeQueue(run).run(f.file);assert.equal(calls,3,'new process must validate the durable idempotency key again');
});
test('operator queue rejects injected roles, oversized/malformed intents and public permissions',t=>{
 const f=fixture(t),command={office:'documents',request:id,sequence:43,key:'k'};
 for(const body of [{version:1,commands:[{...command,role:'chief'}]},{version:1,commands:[{...command,sequence:-1}]},{version:1,commands:[command,command]},{version:1,commands:Array(17).fill(command)}]){
  writeFileSync(f.file,JSON.stringify(body),{mode:0o600});assert.throws(()=>deliveryResumes(f.file),/INVALID_|DUPLICATE_|UNKNOWN_FIELD/);
 }
 if(process.platform!=='win32'){writeFileSync(f.file,JSON.stringify({version:1,commands:[command]}));chmodSync(f.file,0o644);assert.throws(()=>deliveryResumes(f.file),/INVALID_DELIVERY_RESUME_FILE/);}
});
test('operator CLI refuses read-only activation and conflicting/stale lock without changing state',t=>{
 const f=fixture(t);writeFileSync(f.config,JSON.stringify({...f.body,mode:'read-only'}));assert.equal(cli(f.config).status,1);
 writeFileSync(f.config,JSON.stringify(f.body));writeFileSync(f.config+'.resume.lock','existing',{mode:0o600});assert.equal(cli(f.config).status,1);
 assert.equal(readFileSync(f.config+'.resume.lock','utf8'),'existing');assert.deepEqual(JSON.parse(readFileSync(f.config,'utf8')),f.body);
});
