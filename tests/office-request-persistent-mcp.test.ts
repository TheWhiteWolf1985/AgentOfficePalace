import assert from 'node:assert/strict';
import {test} from 'node:test';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {requestFixture} from './support/request-fixture.js';
import {listenRequests} from '../src/server/requests/http.js';
import {policyHash} from '../src/server/requests/policy.js';

const sdk=new URL('../bin/office-ingress/node_modules/@modelcontextprotocol/sdk/dist/esm/',import.meta.url);
const {Client}=await import(new URL('client/index.js',sdk).href);
const {StreamableHTTPClientTransport}=await import(new URL('client/streamableHttp.js',sdk).href);
const {startAdapter}=await import('../bin/office-ingress/server.mjs');

test('persistent requester can submit and clarify through the real MCP SDK, with live revocation and no business completion',async t=>{
  const f=requestFixture(t);f.alice.grant.expires=null;f.setNow(100*365*86400000);
  const socket=process.platform==='win32'?'\\\\.\\pipe\\aop-persistent-'+randomUUID():path.join(f.dir,'persistent.sock');
  const backend=await listenRequests(f.service,socket);t.after(()=>backend.close());
  const server=startAdapter({socket,port:0});await new Promise<void>(r=>server.once('listening',r));t.after(()=>server.close());
  const client=new Client({name:'persistent-requester-fixture',version:'1'},{capabilities:{}});
  await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:'+(server.address() as any).port+'/mcp'),{
    requestInit:{headers:{Authorization:'Bearer '+f.alice.token,'X-AOP-Instance':f.instance,'X-AOP-Contract':'1'}},redirect:'error'}));
  t.after(()=>client.close());assert.equal((await client.listTools()).tools.length,8);
  const received=await client.callTool({name:'office_submit',arguments:{office:'documents',title:'Synthetic persistent request',criteria:['valid Markdown'],key:'persistent-mcp',policyHash:policyHash(f.binding.policy)}});
  assert.equal(received.isError,undefined);const id=received.structuredContent.request;assert.equal(typeof id,'string');
  const row=f.store.get(id)!;
  const amended=await client.callTool({name:'office_clarify',arguments:{office:'documents',request:id,sequence:row.sequence,key:'persistent-clarify',text:'Synthetic clarification'}});
  assert.equal(amended.isError,undefined);assert.equal(amended.structuredContent.receipt,'clarification-recorded');
  assert.equal(f.store.get(id)!.clarifications.length,1);assert.equal(f.provider.creates,0);
  f.alice.grant.revoked=true;await assert.rejects(client.listTools());
  assert.equal(f.store.get(id)!.delivery,undefined);
});
