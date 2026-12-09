import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {SshPublisher} from '../../src/server/requests/publisher.js';
import {documentationPolicy} from '../../src/server/requests/policy.js';
import {changeFiles,changeDigest} from '../../src/server/requests/changes.js';
import {fingerprint} from '../../src/server/requests/security.js';
import type {RequestRow,ChangedFile} from '../../src/server/requests/contract.js';
const root=process.env.AOP_DOCUMENTATION_QA;
if(root!=='/var/lib/agent-office-palace/doc-qa-20261209')throw Error('Explicit isolated test required');
const privateDir=path.join(root,'publisher-private'),f=JSON.parse(readFileSync(path.join(privateDir,'fixture.json'),'utf8')),target=JSON.parse(readFileSync(path.join(privateDir,'target.json'),'utf8'));
const binding={id:f.office,name:'Synthetic documentation',chief:'chief',provider:'forgejo' as const,server:f.server,repositoryId:f.repositoryId,repository:f.repository,owner:{instance:f.instance,generation:1},policy:documentationPolicy()};
binding.policy.publication='verified-git-target';binding.policy.documentation={version:1,target:target.id,allowed:['pages/','indexes/'],protected:['pages/private/'],sources:['sources/'],reviewers:{writing:2,analysis:2,editing:2},maxFiles:32,maxFileBytes:1048576,maxTotalBytes:4194304};
const result=await new SshPublisher(target).inspect(binding,f.instance);console.log(JSON.stringify({ssh:'forced-command protocol verified',...result}));
if(process.argv[2]==='publish'){
  const api=async(suffix:string,method='GET',body?:unknown)=>{const response=await fetch(new URL('/api/v1/repos/'+f.repository+suffix,f.server),{method,redirect:'error',headers:{Authorization:'Basic '+Buffer.from(f.owner.login+':'+f.owner.password).toString('base64'),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10_000)});assert.ok(response.ok,'Synthetic setup API '+response.status);return response.status===204?undefined:response.json();};
  const base=(await api('/branches/main')).commit.id;assert.equal(base,result.head);
  const files:ChangedFile[]=[];
  for(const [file,value]of [['indexes/Home.md','# Index\n- [Transport fixture](../pages/transport.md)\n'],['pages/transport.md','# Synthetic transport fixture 🧪\n'+('Testo fittizio per verificare il trasferimento UTF-8 su disco.\n').repeat(1000)]]){
    const old=file.startsWith('indexes/')?await api('/contents/'+file+'?ref='+base):undefined;
    const bytes=Buffer.from(value);files.push({path:file,operation:old?'update':'create',before:old?fingerprint(Buffer.from(old.content,'base64').toString('utf8')):null,after:fingerprint(value),bytes:bytes.length});
    await api('/contents/'+file,old?'PUT':'POST',{branch:'main',message:'Synthetic publisher transport qualification',...(old?{sha:old.sha}:{}),content:bytes.toString('base64')});
  }
  const merge=(await api('/branches/main')).commit.id,manifest=changeFiles(binding,files),digest=changeDigest(base,manifest),id=randomUUID();
  const row:RequestRow={id,office:f.office,requester:'synthetic-transport-harness',assigned:[],revision:1,sequence:1,title:'Receiver transport only',criteria:[],clarifications:[],policyHash:'transport-only',receivedAt:Date.now(),execution:'publishing',attempt:1,approvals:[],
    changes:{version:1,base,sha:merge,digest,files:manifest,author:'synthetic-harness'},pr:{id:1,sha:merge,state:'merged',merge},publication:{target:target.id,merge,state:'pending'}};
  const publisher=new SshPublisher(target),first=await publisher.apply('publish',binding,f.instance,row),replay=await publisher.apply('publish',binding,f.instance,row),verified=await publisher.apply('verify',binding,f.instance,row);
  assert.deepEqual(first,replay);assert.deepEqual(first,verified);assert.equal(first.files.length,2);
  const args=['-F','none','-T','-p',String(target.port),'-i',target.keyFile,'-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile='+target.knownHostsFile,target.user+'@'+target.host];
  const shell=spawnSync('ssh',[...args,'printf ARBITRARY_SHELL_MUST_NOT_RUN'],{input:'',encoding:'utf8',timeout:15000});assert.notEqual(shell.status,0);assert.ok(!shell.stdout.includes('ARBITRARY_SHELL_MUST_NOT_RUN'));
  const forward=spawnSync('ssh',[...args.slice(0,-1),'-W','127.0.0.1:53212',args.at(-1)!],{input:'',encoding:'utf8',timeout:15000});assert.notEqual(forward.status,0);assert.equal(forward.stdout,'');
  const bad=path.join(privateDir,'wrong-host-key');const publicKey=readFileSync(target.keyFile+'.pub','utf8').trim().split(' ');writeFileSync(bad,'127.0.0.1 '+publicKey[0]+' '+publicKey[1]+'\n',{mode:0o600});
  try{await assert.rejects(new SshPublisher({...target,knownHostsFile:bad}).inspect(binding,f.instance));}finally{unlinkSync(bad);}
  writeFileSync(path.join(root,'publisher-transport-evidence.json'),JSON.stringify({test:'real SSH/Git/SQLite receiver transport; not a workflow completion',files:manifest,base,merge,receipt:first,replayIdentical:true,shellDenied:true,forwardDenied:true,wrongHostKeyDenied:true},null,2),{mode:0o600});
  console.log('Real SSH publication/replay/verification and shell/forward/host-key negatives: PASS');
}
