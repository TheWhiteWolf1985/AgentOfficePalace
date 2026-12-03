import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
const sdk=new URL('../../bin/office-ingress/node_modules/@modelcontextprotocol/sdk/dist/esm/',import.meta.url);
const {Client}=await import(new URL('client/index.js',sdk).href);
const {StreamableHTTPClientTransport}=await import(new URL('client/streamableHttp.js',sdk).href);
const root=process.env.AOP_REQUEST_TEST_ROOT,endpoint=process.env.AOP_REQUEST_TEST_ENDPOINT;
assert(root?.includes('request-stack'));assert(endpoint?.startsWith('https://127.0.0.1:'));
const {instance,token}=JSON.parse(readFileSync(path.join(root,'requester.json'),'utf8'));
const client=new Client({name:'synthetic-container-check',version:'1'},{capabilities:{}});
try {
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint),{requestInit:{headers:{Authorization:'Bearer '+token,'X-AOP-Instance':instance,'X-AOP-Contract':'1'}}}));
  const tools=await client.listTools();assert.equal(tools.tools.length,5);
  const identity=(await client.callTool({name:'office_identity',arguments:{}})).structuredContent;
  assert.equal(identity.instance,instance);assert.equal(identity.capabilities.mutations,false);
  const offices=(await client.callTool({name:'office_offices',arguments:{}})).structuredContent;assert.equal(offices.offices.length,1);
  assert.equal((await client.callTool({name:'office_submit',arguments:{}})).isError,true);
  console.log(JSON.stringify({verified:true,transport:'TLS plus private socket',instanceMatched:true,tools:tools.tools.length,mutations:false}));
}finally{await client.close();}
