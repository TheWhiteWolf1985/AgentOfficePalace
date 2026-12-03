/** Explicit synthetic Linux container fixture; never imported by application startup. */
import { mkdirSync,existsSync,writeFileSync,readFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { machineGrant } from '../../src/server/requests/security.js';
import { documentationPolicy } from '../../src/server/requests/policy.js';
import { startRequestRuntime } from '../../src/server/requests/runtime.js';

const root=process.env.AOP_REQUEST_TEST_ROOT;
if(!root||!path.isAbsolute(root)||!root.includes('request-stack'))throw Error('Explicit synthetic fixture root required');
mkdirSync(root,{recursive:true,mode:0o700});
const credentials=path.join(root,'requester.json'),grantsFile=path.join(root,'grants.json'),tokenFile=path.join(root,'tracker-token');
if(!existsSync(credentials)) {
  const instance=randomUUID(),grant=machineGrant(instance,'synthetic-requester',['documents'],['discover','read']);
  writeFileSync(credentials,JSON.stringify({instance,token:grant.token}),{mode:0o600});
  writeFileSync(grantsFile,JSON.stringify([grant.grant]),{mode:0o600});writeFileSync(tokenFile,'non-authorizing-fixture',{mode:0o600});
}
const {instance}=JSON.parse(readFileSync(credentials,'utf8')),configFile=path.join(root,'configuration.json');
writeFileSync(configFile,JSON.stringify({version:1,mode:'read-only',instance,server:'https://forgejo.invalid/',grantsFile,trackerTokenFile:tokenFile,
  offices:[{id:'documents',name:'Synthetic documentation',chief:'synthetic-chief',provider:'forgejo',server:'https://forgejo.invalid/',repositoryId:1,
    repository:'synthetic/documents',owner:{instance,generation:1},policy:documentationPolicy()}]}),{mode:0o600});
process.env.AGENT_OFFICE_REQUESTS_CONFIG=configFile;
const runtime=await startRequestRuntime(root,b=>b.id==='documents');if(!runtime)throw Error('Fixture startup failed');
writeFileSync(path.join(root,'ready.json'),JSON.stringify({socket:runtime.socket,instance,pid:process.pid}));
process.once('SIGTERM',()=>{void runtime.stop().catch(()=>{process.exitCode=1;});});
