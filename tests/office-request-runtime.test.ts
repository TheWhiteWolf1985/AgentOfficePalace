import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, writeFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { startRequestRuntime } from '../src/server/requests/runtime.js';
import { machineGrant } from '../src/server/requests/security.js';
import { documentationPolicy } from '../src/server/requests/policy.js';

test('default startup creates no listener, directory, database or credentials',async()=>{
  const previous=process.env.AGENT_OFFICE_REQUESTS_CONFIG,dir=mkdtempSync(path.join(tmpdir(),'aop-runtime-'));
  try{delete process.env.AGENT_OFFICE_REQUESTS_CONFIG;assert.equal(await startRequestRuntime(dir,()=>false),undefined);assert.deepEqual(readdirSync(dir),[]);}
  finally{if(previous===undefined)delete process.env.AGENT_OFFICE_REQUESTS_CONFIG;else process.env.AGENT_OFFICE_REQUESTS_CONFIG=previous;rmSync(dir,{recursive:true,force:true});}
});
test('production runtime rejects a mutable flag instead of trusting self-asserted gates',async()=>{
  const previous=process.env.AGENT_OFFICE_REQUESTS_CONFIG,dir=mkdtempSync(path.join(tmpdir(),'aop-runtime-')),file=path.join(dir,'configuration.json');
  try{writeFileSync(file,JSON.stringify({version:1,mode:'mutable',instance:randomUUID(),offices:[]}),{mode:0o600});process.env.AGENT_OFFICE_REQUESTS_CONFIG=file;
    await assert.rejects(startRequestRuntime(dir,()=>true),/INVALID_REQUEST_CONFIGURATION/);assert.equal(existsSync(path.join(dir,'requests')),false);}
  finally{if(previous===undefined)delete process.env.AGENT_OFFICE_REQUESTS_CONFIG;else process.env.AGENT_OFFICE_REQUESTS_CONFIG=previous;rmSync(dir,{recursive:true,force:true});}
});
test('opt-in private runtime reads live grant revocation without creating operational state',async()=>{
  const previous=process.env.AGENT_OFFICE_REQUESTS_CONFIG,dir=mkdtempSync(path.join(tmpdir(),'aop-runtime-')),instance=randomUUID();
  let runtime:Awaited<ReturnType<typeof startRequestRuntime>>;
  try{
    const file=path.join(dir,'configuration.json'),grantsFile=path.join(dir,'grants.json'),trackerTokenFile=path.join(dir,'tracker-token');
    const grant=machineGrant(instance,'synthetic-requester',['documents'],['discover','read']);
    writeFileSync(grantsFile,JSON.stringify([grant.grant]),{mode:0o600});writeFileSync(trackerTokenFile,'synthetic-fixture-only',{mode:0o600});
    const offices=[{id:'documents',name:'Synthetic',chief:'chief',provider:'forgejo',server:'https://forgejo.invalid',repositoryId:1,
      repository:'test/documents',owner:{instance,generation:1},policy:documentationPolicy()}];
    writeFileSync(file,JSON.stringify({version:1,mode:'read-only',instance,server:'https://forgejo.invalid',grantsFile,trackerTokenFile,offices}),{mode:0o600});
    process.env.AGENT_OFFICE_REQUESTS_CONFIG=file;runtime=await startRequestRuntime(dir,()=>true);assert.ok(runtime);
    const call=()=>new Promise<{status:number;body:any}>((resolve,reject)=>{
      const request=http.request({socketPath:runtime!.socket,path:'/command',method:'POST',headers:{Authorization:'Bearer '+grant.token,
        'X-AOP-Instance':instance,'X-AOP-Contract':'1','Content-Type':'application/json'}},res=>{let body='';res.on('data',c=>{body+=c;});res.on('end',()=>resolve({status:res.statusCode!,body:JSON.parse(body)}));});
      request.on('error',reject);request.end(JSON.stringify({operation:'identity',arguments:{}}));
    });
    const before=await call();assert.equal(before.status,200);assert.equal(before.body.capabilities.mutations,false);assert.ok(before.body.software.commit);
    const at=Date.now();grant.grant.revoked=true;writeFileSync(grantsFile,JSON.stringify([grant.grant]));assert.equal((await call()).status,401);assert.ok(Date.now()-at<1000);
    assert.equal(existsSync(path.join(dir,'requests','operations.sqlite3')),false);
  }finally{runtime?.stop();await new Promise(r=>setTimeout(r,30));if(previous===undefined)delete process.env.AGENT_OFFICE_REQUESTS_CONFIG;else process.env.AGENT_OFFICE_REQUESTS_CONFIG=previous;rmSync(dir,{recursive:true,force:true});}
});
