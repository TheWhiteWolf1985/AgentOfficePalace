import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { requestFixture } from './support/request-fixture.js';
import { listenRequests, redact } from '../src/server/requests/http.js';
import { LIMITS } from '../src/server/requests/contract.js';
import { policyHash } from '../src/server/requests/policy.js';

const sdk=new URL('../bin/office-ingress/node_modules/@modelcontextprotocol/sdk/dist/esm/',import.meta.url);
const {Client}=await import(new URL('client/index.js',sdk).href);
const {StreamableHTTPClientTransport}=await import(new URL('client/streamableHttp.js',sdk).href);
const {startAdapter,backend,TRANSPORT_LIMITS}=await import('../bin/office-ingress/server.mjs');

test('real SDK client talks HTTP to dedicated adapter and private backend, read-only',async t=>{
  const f=requestFixture(t,false),socket=process.platform==='win32'?'\\\\.\\pipe\\aop-test-'+randomUUID():path.join(f.dir,'backend.sock');
  const privateServer=await listenRequests(f.service,socket);t.after(()=>privateServer.close());
  const server=startAdapter({socket,port:0});await new Promise<void>(r=>server.once('listening',r));t.after(()=>server.close());
  const port=(server.address() as any).port,url=new URL('http://127.0.0.1:'+port+'/mcp');
  const headers={Authorization:'Bearer '+f.caller.token,'X-AOP-Instance':f.instance,'X-AOP-Contract':'1'};
  const client=new Client({name:'office-synthetic-client',version:'1'},{capabilities:{}});
  await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers},redirect:'error'}));t.after(()=>client.close());
  const listing=await client.listTools();assert.deepEqual(listing.tools.map((x:any)=>x.name),['office_identity','office_offices','office_policy','office_status','office_delivery']);
  const result=await client.callTool({name:'office_identity',arguments:{}});assert.equal(result.structuredContent.capabilities.mutations,false);
  assert.equal((await client.callTool({name:'office_offices',arguments:{}})).structuredContent.offices[0].id,'documents');
  assert.equal((await client.callTool({name:'office_policy',arguments:{office:'documents'}})).isError,undefined);
  assert.equal((await client.callTool({name:'office_submit',arguments:{}})).isError,true);
  assert.equal((f.store.db.prepare('select count(*) n from requests').get() as any).n,0);assert.equal(f.provider.creates,0);
  f.alice.grant.revoked=true;await assert.rejects(client.listTools());
});
test('HTTP rejects incompatible contract/protocol, wrong instance, hostile Origin and payload',async t=>{
  const f=requestFixture(t,false),socket=process.platform==='win32'?'\\\\.\\pipe\\aop-test-'+randomUUID():path.join(f.dir,'backend.sock');
  const privateServer=await listenRequests(f.service,socket);t.after(()=>privateServer.close());
  const server=startAdapter({socket,port:0});await new Promise<void>(r=>server.once('listening',r));t.after(()=>server.close());
  const url='http://127.0.0.1:'+(server.address() as any).port+'/mcp';
  const base={Authorization:'Bearer '+f.caller.token,'X-AOP-Instance':f.instance,'X-AOP-Contract':'1','Content-Type':'application/json',Accept:'application/json, text/event-stream'};
  const payload={jsonrpc:'2.0',id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'test',version:'1'}}};
  for(const [extra,status] of [[{'X-AOP-Contract':'2'},409],[{'X-AOP-Instance':'another-instance'},403],[{Origin:'http://evil.invalid'},403],[{Authorization:'Bearer '+ 'x'.repeat(43)},401]]){
    const r=await fetch(url,{method:'POST',headers:{...base,...extra},body:JSON.stringify(payload)});assert.equal(r.status,status);
    assert.equal((await r.text()).includes(f.caller.token),false);
  }
  assert.equal((await fetch(url,{method:'POST',headers:base,body:JSON.stringify({...payload,params:{...payload.params,protocolVersion:'2099-01-01'}})})).status,409);
  assert.equal((await fetch(url,{method:'POST',headers:base,body:'{'})).status,400);
  assert.equal((await fetch(url,{method:'POST',headers:base,body:'x'.repeat(65_537)})).status,413);
});
test('backend outage is a closed error and never a shell or alternate destination',async t=>{
  const server=startAdapter({socket:'missing-synthetic-socket',port:0});await new Promise<void>(r=>server.once('listening',r));t.after(()=>server.close());
  const r=await fetch('http://127.0.0.1:'+(server.address() as any).port+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+'x'.repeat(43),
    'X-AOP-Instance':'test','X-AOP-Contract':'1','Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})});assert.equal(r.status,503);
});
test('response redaction removes exact machine credential and recognized provider secrets',()=>{
  const token='z'.repeat(43);assert.deepEqual(redact({value:'test '+token,other:'Bearer '+ 'a'.repeat(43)},token),{value:'test [redacted]',other:'[redacted]'});
});

test('long approved policies roundtrip intact through backend and MCP text/structured serialization',async t=>{
  assert.equal(TRANSPORT_LIMITS.bodyBytes,LIMITS.bodyBytes);
  assert.equal(TRANSPORT_LIMITS.backendResponseBytes,LIMITS.responseBytes);
  assert.equal(TRANSPORT_LIMITS.mcpResponseBytes,LIMITS.mcpResponseBytes);
  const f=requestFixture(t,false),socket=process.platform==='win32'?'\\\\.\\pipe\\aop-policy-'+randomUUID():path.join(f.dir,'backend.sock');
  const privateServer=await listenRequests(f.service,socket);t.after(()=>privateServer.close());
  const server=startAdapter({socket,port:0});await new Promise<void>(r=>server.once('listening',r));t.after(()=>server.close());
  const url=new URL('http://127.0.0.1:'+(server.address() as any).port+'/mcp');
  const headers={Authorization:'Bearer '+f.caller.token,'X-AOP-Instance':f.instance,'X-AOP-Contract':'1'};
  const client=new Client({name:'long-policy-client',version:'1'},{capabilities:{}});
  await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers},redirect:'error'}));t.after(()=>client.close());
  for(const guidance of ['A'.repeat(17824),'😀'.repeat(LIMITS.policyBytes/4),'\n\t"\\'.repeat(LIMITS.policyBytes/4)]) {
    f.binding.policy.guidance=guidance;
    const listing=await client.callTool({name:'office_offices',arguments:{}});
    assert.equal(listing.structuredContent.offices[0].policy,policyHash(f.binding.policy));
    const result=await client.callTool({name:'office_policy',arguments:{office:f.binding.id}});
    assert.equal(result.isError,undefined);
    assert.equal(result.structuredContent.policy.guidance,guidance);
    assert.equal(JSON.parse(result.content[0].text).policy.guidance,guidance);
    assert.ok(Buffer.byteLength(JSON.stringify(result))<LIMITS.mcpResponseBytes);
  }
  f.binding.policy.guidance='😀'.repeat(LIMITS.policyBytes/4)+'x';
  const rejected=await client.callTool({name:'office_policy',arguments:{office:f.binding.id}});
  assert.equal(rejected.isError,true);
  assert.match(rejected.content[0].text,/POLICY_GUIDANCE_LIMIT/);
  const rejectedListing=await client.callTool({name:'office_offices',arguments:{}});
  assert.equal(rejectedListing.isError,true);
  assert.match(rejectedListing.content[0].text,/POLICY_GUIDANCE_LIMIT/);
  assert.equal(f.provider.creates,0);
});

test('backend response reader preserves UTF-8 split inside a multibyte character and bounds bytes',async t=>{
  const f=requestFixture(t,false),socket=process.platform==='win32'?'\\\\.\\pipe\\aop-chunk-'+randomUUID():path.join(f.dir,'chunks.sock');
  let oversized=false;
  const privateServer=http.createServer((_req,res)=>{
    res.writeHead(200,{'Content-Type':'application/json'});
    const raw=Buffer.from(JSON.stringify({guidance:oversized?'x'.repeat(LIMITS.responseBytes):'first😀last'}));
    const cut=oversized?10:raw.indexOf(Buffer.from('😀'))+1;
    res.write(raw.subarray(0,cut));setImmediate(()=>res.end(raw.subarray(cut)));
  });
  await new Promise<void>(r=>privateServer.listen(socket,r));t.after(()=>privateServer.close());
  const headers={authorization:'Bearer '+f.caller.token,'x-aop-instance':f.instance,'x-aop-contract':'1'};
  const value=await backend(socket,headers,'policy',{});
  assert.equal(value.data.guidance,'first😀last');
  oversized=true;await assert.rejects(backend(socket,headers,'policy',{}),/RESPONSE_LIMIT/);
});

test('office_status exposes registry failure and recovery to the authorized requester',async t=>{
  const f=requestFixture(t),socket=process.platform==='win32'?'\\\\.\\pipe\\aop-test-'+randomUUID():path.join(f.dir,'backend.sock');
  const {request}=await f.submit(),office=f.binding.id;
  const {registryError}=await import('../src/server/requests/registry-failure.js');
  const reason=registryError('TIMEOUT');
  f.store.update(request,f.store.get(request)!.sequence,'document-registry-blocked',row=>{
    row.execution='working';row.blocked={code:reason.code,action:reason.hint,at:100};
  });
  const privateServer=await listenRequests(f.service,socket);t.after(()=>privateServer.close());
  const server=startAdapter({socket,port:0});await new Promise<void>(r=>server.once('listening',r));t.after(()=>server.close());
  for(const [who,allowed] of [[f.alice,true],[f.bob,false]] as const){
    const headers={Authorization:'Bearer '+who.token,'X-AOP-Instance':f.instance,'X-AOP-Contract':'1'};
    const client=new Client({name:'office-synthetic-client',version:'1'},{capabilities:{}});
    const url=new URL('http://127.0.0.1:'+(server.address() as any).port+'/mcp');
    await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers},redirect:'error'}));t.after(()=>client.close());
    const result=await client.callTool({name:'office_status',arguments:{office,request}});
    if(!allowed){
      assert.equal(result.isError,true);assert.doesNotMatch(JSON.stringify(result),/REGISTRY_TIMEOUT|stage-changes/);continue;
    }
    const row=result.structuredContent;
    assert.equal(row.progress.phase,'blocked');assert.equal(row.blocked.code,'DOCUMENT_REGISTRY_TIMEOUT');
    assert.match(row.blocked.action,/stage-changes/);assert.equal(row.delivery,null);
  }
});

test('MCP serialized-result expansion is bounded with an explicit error',async t=>{
  const server=startAdapter({socket:'synthetic',port:0,call:async(_s:any,_h:any,operation:string)=>({status:200,data:
    operation==='identity'?{software:{version:'test'},capabilities:{mutations:false}}:{guidance:'"'.repeat(LIMITS.mcpResponseBytes)}})});
  await new Promise<void>(r=>server.once('listening',r));t.after(()=>server.close());
  const client=new Client({name:'bounded-policy-client',version:'1'},{capabilities:{}});
  await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:'+(server.address() as any).port+'/mcp'),{
    requestInit:{headers:{Authorization:'Bearer '+'x'.repeat(43),'X-AOP-Instance':'synthetic','X-AOP-Contract':'1'}}}));t.after(()=>client.close());
  const result=await client.callTool({name:'office_policy',arguments:{office:'synthetic'}});
  assert.equal(result.isError,true);assert.match(result.content[0].text,/RESPONSE_LIMIT/);
  assert.ok(Buffer.byteLength(JSON.stringify(result))<1024);
});

test('SDK submit and link advertise the same Unicode limit and report every offending index without leaking the text',async t=>{
  const f=requestFixture(t),socket=process.platform==='win32'?'\\\\.\\pipe\\aop-test-'+randomUUID():path.join(f.dir,'backend.sock');
  const privateServer=await listenRequests(f.service,socket);t.after(()=>privateServer.close());
  const server=startAdapter({socket,port:0});await new Promise<void>(r=>server.once('listening',r));t.after(()=>server.close());
  const port=(server.address() as any).port,url=new URL('http://127.0.0.1:'+port+'/mcp');
  const headers={Authorization:'Bearer '+f.caller.token,'X-AOP-Instance':f.instance,'X-AOP-Contract':'1'};
  const client=new Client({name:'office-synthetic-client',version:'1'},{capabilities:{}});
  await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers},redirect:'error'}));t.after(()=>client.close());

  f.alice.grant.linkableIssues={documents:[72]};
  const listing=await client.listTools();
  for(const name of ['office_submit','office_link']){
    const tool=listing.tools.find((x:any)=>x.name===name);
    assert.equal(tool.inputSchema.properties.criteria.items.maxLength,500);
    assert.ok(!tool.inputSchema.required.includes('sources'));
    const args={office:'documents',title:'Test',key:name,policyHash:policyHash(f.binding.policy),...(name==='office_link'?{issue:72}:{})};
    const invalid=await client.callTool({name,arguments:{...args,criteria:['😀'.repeat(501),'ok','X'.repeat(504)]}});
    assert.equal(invalid.isError,true);
    assert.deepEqual(JSON.parse(invalid.content[0].text),{error:'CRITERIA_TOO_LONG',issues:[{field:'criteria',index:0,length:501,limit:500},{field:'criteria',index:2,length:504,limit:500}]});
    assert.equal(f.provider.creates,0);
    const command={name,arguments:{...args,criteria:['😀'.repeat(500)]}};
    const a=await client.callTool(command),b=await client.callTool(command);
    assert.ok(a.structuredContent.request);
    assert.equal(a.structuredContent.request,b.structuredContent.request);assert.equal(b.structuredContent.replay,true);
  }
  assert.equal(f.store.list('documents').length,2);
});
