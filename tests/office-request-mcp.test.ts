import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { requestFixture } from './support/request-fixture.js';
import { listenRequests, redact } from '../src/server/requests/http.js';

const sdk=new URL('../bin/office-ingress/node_modules/@modelcontextprotocol/sdk/dist/esm/',import.meta.url);
const {Client}=await import(new URL('client/index.js',sdk).href);
const {StreamableHTTPClientTransport}=await import(new URL('client/streamableHttp.js',sdk).href);
const {startAdapter}=await import('../bin/office-ingress/server.mjs');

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
