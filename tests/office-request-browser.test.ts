import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { requestsRoute } from '../src/server/http/routes/requests.js';
import { requestFixture } from './support/request-fixture.js';
import { policyHash } from '../src/server/requests/policy.js';

test('browser requester uses the same durable command service, scopes, revocation and object checks as MCP',async t=>{
  const f=requestFixture(t);f.alice.grant.browserAccount='named-alice';
  let account:string|undefined='named-alice';
  const ctx={cfg:{trustProxy:false},accounts:{get:(id:string)=>id==='named-alice'||id==='unscoped'},
    auth:{fromRequest:()=>account?{account:{id:account}}:undefined},requestServices:{service:f.service}};
  const server=http.createServer((req,res)=>void requestsRoute.handle(ctx as any,{req,res,session:{account:account?{id:account}:undefined},url:new URL('http://localhost/'),path:'/api/requests/command'} as any));
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  const url='http://127.0.0.1:'+(server.address() as any).port;
  const call=(operation:string,args:unknown,origin=url)=>fetch(url,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({operation,arguments:args})});
  const args={office:'documents',title:'Synthetic browser request',criteria:['fiction only'],key:'browser-command',policyHash:policyHash(f.binding.policy)};
  assert.equal((await call('submit',args,'https://foreign.invalid')).status,403);
  assert.equal((await call('submit',args,url.replace('http:','https:'))).status,403);
  assert.equal(f.store.db.prepare('select count(*) n from requests').get()!.n,0);
  const received=await (await call('submit',args)).json() as any;
  assert.equal(received.receipt,'received');assert.equal((await (await call('submit',args)).json() as any).request,received.request);
  assert.equal(f.provider.creates,0); // Receipt is not provider registration or chief acceptance.
  const machine={...f.caller,token:f.bob.token};
  await assert.rejects(f.service.call('status',{office:'documents',request:received.request},machine),/NOT_FOUND/);
  account='unscoped';assert.equal((await call('identity',{})).status,401);
  account=undefined;assert.equal((await call('identity',{})).status,401);
  account='named-alice';f.alice.grant.revoked=true;assert.equal((await call('status',{office:'documents',request:received.request})).status,401);
  await assert.rejects(f.service.call('identity',{},f.caller),/UNAUTHORIZED/); // Browser grants are never bearer credentials.
});

for(const operation of ['status','delivery'])for(const revoke of ['account','session'])
test(`browser ${operation} withholds response when ${revoke} is revoked during tracker observation`,async t=>{
  const f=requestFixture(t);f.alice.grant.browserAccount='named-alice';let active=true,sessionActive=true;
  const ctx={cfg:{trustProxy:false},accounts:{get:(id:string)=>id==='named-alice'&&active},
    auth:{fromRequest:()=>sessionActive?{account:{id:'named-alice'}}:undefined},requestServices:{service:f.service}};
  const server=http.createServer((req,res)=>void requestsRoute.handle(ctx as any,{req,res,session:{account:{id:'named-alice'}},url:new URL('http://localhost/'),path:'/api/requests/command'}as any));
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  const url='http://127.0.0.1:'+(server.address()as any).port;
  const call=(op:string,args:unknown)=>fetch(url,{method:'POST',headers:{Origin:url,'Content-Type':'application/json'},body:JSON.stringify({operation:op,arguments:args})});
  const r=await(await call('submit',{office:'documents',title:'Private request',criteria:['fiction'],key:'private',policyHash:policyHash(f.binding.policy)})).json()as any;
  f.provider.issues.push({issueId:1,number:1,state:'open',observedAt:100,repositoryId:1,server:f.binding.server,marker:r.request});
  f.store.update(r.request,1,'registered',row=>{row.issue={...f.provider.issues[0]};});
  const original=f.provider.issue.bind(f.provider);f.provider.issue=async(...args)=>{
    const facts=await original(...args);if(revoke==='account')active=false;else sessionActive=false;return facts;
  };
  const response=await call(operation,{office:'documents',request:r.request});
  assert.equal(response.status,401);assert.deepEqual(await response.json(),{error:'UNAUTHORIZED'});
});
