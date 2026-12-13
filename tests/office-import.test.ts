import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { officePackagesRoute } from '../src/server/http/routes/office-packages.js';
import { OfficeImporter } from '../src/server/office-package-import.js';
import { createOfficePackage } from '../src/server/office-package-format.js';
import { readPortableOffice, readPortableOfficeSnapshot } from '../src/server/office-package-export.js';
import { readImports, pendingImportFloors } from '../src/server/office-import-journal.js';
import { openConfiguration, officeImportRows } from '../src/server/floor-registry.js';
import { portable, importFixture } from './support/office-import.js';
import { assignForge } from '../src/server/forgejo-agents.js';
import { officeImportActivity, officeImporter, drainOfficeImports } from '../src/server/office-package-import.js';
import { serializeForge } from '../src/server/forgejo-agents.js';
import { atomicConfigurationFile } from '../src/server/configuration-files.js';
import { updateActivity } from '../src/server/http/routes/updates.js';

const source={version:'0.1.341',release:null,commit:'b'.repeat(40)};
function prepare(importer:OfficeImporter,payload=portable()) {
  const bytes=createOfficePackage(payload,source),id=randomUUID(),preview=importer.preview(bytes,id,{createPrivateRepository:true});
  const options={createPrivateRepository:true,officeName:preview.officeName,agentNames:Object.fromEntries(preview.agents.map(a=>[a.key,a.name]))};
  return {bytes,id,preview,options,start:()=>importer.start(bytes,id,options,preview.confirmation,'admin')};
}
function empty(f:Awaited<ReturnType<typeof importFixture>>) {
  assert.equal(f.repos.size,0);assert.equal(f.users.size,0);assert.equal(f.teams.size,0);
  assert.equal(f.building.list().length,0);assert.deepEqual(f.store.snapshot().bindings,[]);assert.deepEqual(readdirSync(f.projects),[]);
  assert.deepEqual([...pendingImportFloors(f.data)],[]);
  const db=openConfiguration(f.data);try {
    for(const table of ['offices','office_desks','agents','agent_settings','office_bindings','agent_containers','agent_forgejo_bindings'])
      assert.equal((db.prepare('SELECT count(*) n FROM '+table).get() as any).n,0,table);
    assert.deepEqual(db.pragma('foreign_key_check'),[]);assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
  }finally{db.close();}
}

test('import creates new private identities and a complete paused office, never a live agent',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone}),p=prepare(importer);
  assert.equal(f.calls.length,0);p.start();assert.equal((await importer.wait(p.id)).state,'completed');
  const job=importer.status(p.id);assert.equal(f.opened.length,1);assert.equal(f.repos.size,1);assert.equal(f.users.size,3);
  const actual=readPortableOffice(f.data,job.floorId!,{provider:'codex'}),expected=portable();
  assert.deepEqual(actual,{...expected,formatVersion:2,profile:{
    mode:'unmanaged',runtime:'codex-docker',contract:1,repository:'manual',publication:'none',roles:{},
    sharedLogin:{'agent-1':true,'agent-2':true,'agent-3':true},policy:null}});
  const db=openConfiguration(f.data);try {
    const agents=db.prepare('SELECT a.id,a.role,a.tenure,c.paused,c.shared_login,b.status,b.repository_id FROM agents a JOIN agent_containers c ON a.id=c.agent_id JOIN agent_forgejo_bindings b ON b.agent_id=a.id').all() as any[];
    assert.equal(agents.length,3);assert.ok(agents.every(a=>a.tenure==='permanent'&&a.paused===1&&a.shared_login===1&&a.status==='ready'));
    assert.equal(new Set(agents.map(a=>a.id)).size,3);
    assert.equal(db.pragma('user_version',{simple:true}),7);assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
  }finally{db.close();}
  assert.equal(new Set([...f.users.values()].map(u=>u.password)).size,3);
  assert.doesNotMatch(JSON.stringify(importer.list()),/password|fixture-token|initialInstructions/);
  assert.equal(existsSync(path.join(f.env.AGENT_OFFICE_CODEX_RUNTIME,'workers')),false);
  assert.ok([...f.repos.values()].every(r=>r.private));
});

for(const stage of ['planned','workspace-created','repository-created','cloning','cloned','agent-1','agent-2','agent-3','prepared','registered'])
test('failure at '+stage+' compensates only its resources',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{if(j.stage===stage)throw Error('test interruption');}}),p=prepare(importer);
  p.start();assert.equal((await importer.wait(p.id)).state,'rolled-back');empty(f);assert.deepEqual(f.opened,[]);
});

test('cancel is explicit and idempotent; another request and retries remain possible',async t=>{
  const f=await importFixture(t);let importer:OfficeImporter;
  importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{if(j.stage==='agent-1'){importer.cancel(j.id);importer.cancel(j.id);}}});
  const p=prepare(importer);p.start();assert.equal((await importer.wait(p.id)).state,'rolled-back');empty(f);
  assert.equal(importer.cancel(p.id).state,'rolled-back');assert.equal(importer.retry(p.id).state,'rolled-back');
  const next=new OfficeImporter(f.ctx,{clone:f.clone}),q=prepare(next);q.start();assert.equal((await next.wait(q.id)).state,'completed');
});

test('an accepted request is idempotent; reuse with a different payload is rejected',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone}),p=prepare(importer);
  p.start();p.start();await importer.wait(p.id);p.start();assert.equal(f.repos.size,1);assert.equal(f.users.size,3);
  const payload=portable();payload.office.name='Other';
  assert.throws(()=>importer.start(createOfficePackage(payload,source),p.id,p.options,p.preview.confirmation,'admin'),/gia usato/);
});

test('stale preview, tampered package and invalid names have zero side effects',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone}),p=prepare(importer);
  assert.throws(()=>importer.start(p.bytes,p.id,{...p.options,officeName:'Changed'},p.preview.confirmation,'admin'),/Anteprima cambiata/);
  assert.throws(()=>importer.start(p.bytes,p.id,{...p.options,agentNames:{'agent-1':'Same','agent-2':'same'}},p.preview.confirmation,'admin'));
  assert.throws(()=>importer.preview(Buffer.from('not a zip'),p.id));assert.throws(()=>importer.preview(p.bytes,'../escape'));
  assert.deepEqual(importer.list(),[]);assert.equal(f.calls.length,0);empty(f);
});

test('name collisions are proposed and editable, retaining the building-wide uniqueness rule',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone}),first=prepare(importer);first.start();await importer.wait(first.id);
  const second=prepare(importer);assert.ok(second.preview.agents.every(a=>a.name!==a.originalName));second.start();await importer.wait(second.id);
  assert.equal(f.building.list().length,2);assert.equal(new Set(f.building.agentNames().map(w=>w.name.toLowerCase())).size,6);
  assert.throws(()=>importer.preview(second.bytes,randomUUID(),{agentNames:{'agent-1':'Capo'}}),/gia un agente/);
});

test('destination defaults are shown in preview and persisted, while source overrides prevail',async t=>{
  const f=await importFixture(t);f.ctx.prompts.agent=()=>({provider:'codex',model:'gpt-6-astra',effort:'low'});
  const importer=new OfficeImporter(f.ctx,{clone:f.clone}),p=prepare(importer);
  assert.equal(p.preview.agents[0].model,'gpt-6.1-terra');assert.equal(p.preview.agents[1].model,'gpt-6-astra');assert.equal(p.preview.agents[1].effort,'high');
  p.start();await importer.wait(p.id);const actual=readPortableOffice(f.data,importer.status(p.id).floorId!,{provider:'codex'});
  assert.equal(actual.agents[1].engine.model.value,'gpt-6-astra');
});

test('Forgejo unavailable during compensation retains a journal and succeeds on recovery after restart',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{
    if(j.stage==='agent-2'){f.faults.deleteAccount=true;throw Error('interruption');}
  }}),p=prepare(importer);p.start();assert.equal((await importer.wait(p.id)).state,'cleanup-required');
  assert.ok(importer.status(p.id).remaining.length);assert.equal(f.repos.size,1);assert.ok(existsSync(readImports(f.data)[0].wrapper));
  f.faults.deleteAccount=false;
  const recovered=new OfficeImporter(f.ctx,{clone:f.clone});await recovered.recover();assert.equal(recovered.status(p.id).state,'rolled-back');empty(f);
});

for(const fault of ['file','repo','branch','marker'] as const)test('externally modified '+fault+' is retained and reported',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{
    if(j.stage!=='agent-1')return;
    if(fault==='file')writeFileSync(path.join(j.floor.dir,'README.md'),'external change');
    if(fault==='repo')f.repos.get(j.floor.repo!)!.description='External owner';
    if(fault==='branch')f.faults.newBranch=true;
    if(fault==='marker')writeFileSync(path.join(j.wrapper,'.office-import-owner.json'),'external');
    throw Error('interruption');
  }}),p=prepare(importer);p.start();assert.equal((await importer.wait(p.id)).state,'cleanup-required');
  assert.equal(f.repos.size,1);assert.equal(f.users.size,1);assert.ok(existsSync(readImports(f.data)[0].wrapper));
  assert.equal(f.building.list().length,0);assert.deepEqual(f.opened,[]);
});

test('a pre-existing repository is never adopted or deleted',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone}),p=prepare(importer);
  f.repos.set(p.preview.repository,{id:333,full_name:p.preview.repository,private:true,description:'existing'});
  p.start();await importer.wait(p.id);assert.equal(f.repos.size,1);assert.equal(f.users.size,0);assert.deepEqual(readdirSync(f.projects),[]);
});

test('a failed account provision is compensated and never opens a partial office',async t=>{
  const f=await importFixture(t);f.faults.failAccount=2;
  const importer=new OfficeImporter(f.ctx,{clone:f.clone}),p=prepare(importer);p.start();
  assert.equal((await importer.wait(p.id)).state,'rolled-back');empty(f);assert.deepEqual(f.opened,[]);
});

test('zero-agent packages create an office without inventing employees',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone}),payload=portable();payload.agents=[];
  const p=prepare(importer,payload);p.start();assert.equal((await importer.wait(p.id)).state,'completed');assert.equal(f.users.size,0);
});

test('HTTP import rejects bad encodings, incomplete uploads and changed previews before provisioning',async t=>{
  const f=await importFixture(t);f.ctx.meOf=()=>({admin:true}) as any;
  const server=http.createServer((req,res)=>{const url=new URL(req.url!,'http://localhost');void officePackagesRoute.handle(f.ctx,{req,res,url,path:url.pathname,session:{}});});
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close();});
  const origin='http://127.0.0.1:'+(server.address() as any).port;
  const bytes=createOfficePackage(portable(),source),id=randomUUID(),input={id,packageBase64:bytes.toString('base64')};
  const post=(action:string,data:object)=>fetch(origin+'/api/office-packages/'+action,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(data)});
  const preview=await (await post('preview',input)).json() as any;
  assert.equal(preview.agents.length,3);assert.equal((await post('import',{...input,confirmation:'wrong',options:{officeName:'Documenti',agentNames:{}}})).status,400);
  assert.equal((await post('preview',{...input,packageBase64:input.packageBase64+'\n'})).status,400);
  assert.equal((await post('preview',{...input,options:[]})).status,400);
  const body=JSON.stringify({...input,options:{officeName:'Documenti',agentNames:{}},confirmation:preview.confirmation});
  await new Promise<void>(resolve=>{
    const req=http.request(origin+'/api/office-packages/import',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}});
    req.on('error',()=>{});req.on('close',resolve);req.write(body.slice(0,body.length>>1));setTimeout(()=>req.destroy(),10);
  });
  assert.deepEqual(readImports(f.data),[]);assert.equal(f.calls.length,0);empty(f);
});

test('retry after partial remote cleanup completes without detached credentials or configuration files',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{
    if(j.stage==='registered'){f.faults.deleteRepository=true;throw Error('interruption');}
  }}),p=prepare(importer);p.start();assert.equal((await importer.wait(p.id)).state,'cleanup-required');
  assert.equal(f.users.size,0);assert.equal(f.teams.size,0);assert.equal(f.building.list().length,1);
  f.faults.deleteRepository=false;const recovered=new OfficeImporter(f.ctx,{clone:f.clone});await recovered.recover();empty(f);
  const privateDir=path.join(f.env.AGENT_OFFICE_CODEX_RUNTIME,'forgejo-identities');assert.deepEqual(readdirSync(privateDir),[]);
});

test('external SQL edits block compensation and keep an incomplete floor closed until recovered',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{
    if(j.stage==='registered'){
      const db=openConfiguration(f.data);try{db.prepare('UPDATE agent_settings SET prompt=? WHERE agent_id=?').run('external',j.workerIds[0]);}finally{db.close();}
      throw Error('interruption');
    }
  }}),p=prepare(importer);p.start();assert.equal((await importer.wait(p.id)).state,'cleanup-required');
  assert.equal(f.opened.length,0);const journal=readImports(f.data)[0];assert.ok(pendingImportFloors(f.data).has(journal.floor.id));
  const db=openConfiguration(f.data);try{db.prepare('UPDATE agent_settings SET prompt=? WHERE agent_id=?').run(portable().agents[0].initialInstructions,journal.workerIds[0]);}finally{db.close();}
  await new OfficeImporter(f.ctx,{clone:f.clone}).recover();empty(f);
});

test('existing offices retain identical SQL rows and private files through a later import rollback',async t=>{
  const f=await importFixture(t),dir=path.join(f.projects,'existing');mkdirSync(dir);
  const existing=f.building.attach(dir,'Existing','', 'owner');
  const read=()=>{const db=openConfiguration(f.data);try{return ['offices','office_desks','office_bindings'].map(table=>
    db.prepare('SELECT * FROM '+table+' WHERE '+(table==='offices'?'id':'office_id')+'=?').all(existing.id));}finally{db.close();}};
  writeFileSync(path.join(dir,'personal.md'),'existing private document');const before=read();
  const importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{if(j.stage==='registered')throw Error('interruption');}}),p=prepare(importer);p.start();
  assert.equal((await importer.wait(p.id)).state,'rolled-back');assert.deepEqual(read(),before);
  assert.equal(readFileSync(path.join(dir,'personal.md'),'utf8'),'existing private document');assert.deepEqual(f.building.list(),[existing]);
  assert.deepEqual(readdirSync(f.projects),['existing']);assert.equal(f.repos.size,0);assert.equal(f.users.size,0);
});

test('SQL registration rejects a lost name race instead of silently renaming the imported agents',async t=>{
  const f=await importFixture(t);
  const make=(folder:string,id:string)=>{
    const dir=path.join(f.projects,folder);mkdirSync(path.join(dir,'.agent-office'),{recursive:true});
    writeFileSync(path.join(dir,'.agent-office','workers.json'),JSON.stringify([{id,name:'Capo',kind:'agent',provider:'codex',runtime:'docker',paused:true,deskId:'desk-1',assignment:{role:'operator',tenure:'temporary'}}]));return dir;
  };
  f.building.attach(make('existing','eeeeeeeeeeee'),'Existing','', 'owner');
  const dir=make('new','ffffffffffff');
  assert.throws(()=>f.building.attachImport({id:'new',dir,name:'New',palette:1,addedAt:Date.now(),addedBy:'admin'}),/occupati/);
  assert.equal(f.building.list().length,1);assert.deepEqual(f.building.agentNames().map(a=>a.name),['Capo']);
});

test('an imported account joined to another organization is protected from destructive compensation',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{
    if(j.stage==='agent-1'){[...f.users.values()][0].extraOrg=true;throw Error('interruption');}
  }}),p=prepare(importer);p.start();assert.equal((await importer.wait(p.id)).state,'cleanup-required');
  assert.equal(f.users.size,1);assert.equal([...f.users.values()][0].org,true);assert.equal(f.repos.size,1);
  [...f.users.values()][0].extraOrg=false;
  await new OfficeImporter(f.ctx,{clone:f.clone}).recover();empty(f);
});

test('a remote without a durable initial HEAD is retained, including edits before recovery',async t=>{
  const f=await importFixture(t);f.faults.failInitialHead=true;
  const importer=new OfficeImporter(f.ctx,{clone:f.clone}),p=prepare(importer);p.start();
  assert.equal((await importer.wait(p.id)).state,'cleanup-required');
  f.faults.failInitialHead=false;f.faults.branchHead='e'.repeat(40);f.faults.newBranch=true;
  await new OfficeImporter(f.ctx,{clone:f.clone}).recover();
  assert.equal(importer.status(p.id).state,'cleanup-required');assert.equal(f.repos.size,1);
  assert.equal(f.calls.some(c=>c.method==='DELETE'&&c.url==='/repos/'+p.preview.repository),false);
});

test('edits immediately after the repository-created checkpoint are detected before deleting the repo',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{
    if(j.stage==='repository-created'){f.faults.branchHead='e'.repeat(40);f.faults.newBranch=true;throw Error('interruption');}
  }}),p=prepare(importer);p.start();assert.equal((await importer.wait(p.id)).state,'cleanup-required');assert.equal(f.repos.size,1);
});

for(const variant of ['partial-owned','complete-legacy','changed-owned','unknown'] as const)
test('seed temporary recovery: '+variant,async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{
    if(j.stage!=='prepared')return;
    const bytes=readFileSync(path.join(j.floor.dir,'.agent-office','floorplan.json'));
    const n=variant==='unknown'?'unrelated.tmp':'floorplan.json.'+(variant==='complete-legacy'?randomUUID():j.id)+'.tmp';
    writeFileSync(path.join(j.floor.dir,'.agent-office',n),variant==='partial-owned'?bytes.subarray(0,bytes.length>>1):variant==='changed-owned'?Buffer.from('external change'):bytes);
    throw Error('interruption');
  }}),p=prepare(importer);p.start();
  if(variant==='partial-owned'||variant==='complete-legacy'){assert.equal((await importer.wait(p.id)).state,'rolled-back');empty(f);}
  else{assert.equal((await importer.wait(p.id)).state,'cleanup-required');assert.equal(f.repos.size,1);assert.equal(f.users.size,3);}
});

test('a process killed before a seed rename leaves recoverable owned temporary files',async t=>{
  const f=await importFixture(t),childFile=path.join(f.root,'kill-seed.mjs');
  const moduleUrl=(relative:string)=>JSON.stringify(pathToFileURL(path.resolve(relative)).href);
  writeFileSync(childFile,`
    import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';import {randomUUID} from 'node:crypto';
    import {execFile} from 'node:child_process';import {promisify} from 'node:util';import path from 'node:path';
    import {Building} from ${moduleUrl('src/server/building.ts')};
    import {portable} from ${moduleUrl('tests/support/office-import.ts')};
    import {OfficeImporter} from ${moduleUrl('src/server/office-package-import.ts')};
    import {createOfficePackage} from ${moduleUrl('src/server/office-package-format.ts')};
    const [root,data,projects]=process.argv.slice(2);
    const original=fs.renameSync;fs.renameSync=(from,to)=>{if(String(to).endsWith(path.join('.agent-office','floorplan.json')))process.kill(process.pid,'SIGKILL');return original(from,to);};syncBuiltinESMExports();
    const ctx={cfg:{dataDir:data},building:new Building(data,projects),floors:new Map(),prompts:{agent:()=>({provider:'codex'})},floorsChanged(){},openFloor(){throw Error('Unexpected open');}};
    const clone=async(_s,_a,_r,destination)=>{await promisify(execFile)('git',['clone','--',path.join(root,'seed'),destination]);};
    const i=new OfficeImporter(ctx,{clone}),bytes=createOfficePackage(portable(),${JSON.stringify(source)}),id=randomUUID(),p=i.preview(bytes,id,{createPrivateRepository:true});
    i.start(bytes,id,{createPrivateRepository:true,officeName:p.officeName,agentNames:Object.fromEntries(p.agents.map(a=>[a.key,a.name]))},p.confirmation,'admin');await i.wait(id);
  `);
  await assert.rejects(promisify(execFile)(process.execPath,['--import',pathToFileURL(path.resolve('node_modules/tsx/dist/loader.mjs')).href,childFile,f.root,f.data,f.projects],{timeout:60000}));
  const j=readImports(f.data)[0];assert.equal(j.stage,'agent-3');
  assert.ok(readdirSync(path.join(j.floor.dir,'.agent-office')).includes('floorplan.json.'+j.id+'.tmp'));
  const importer=new OfficeImporter(f.ctx,{clone:f.clone});await importer.recover();assert.equal(importer.status(j.id).state,'rolled-back');empty(f);
});

test('token creation failure cleans imported accounts even when disabled accounts reject Basic authentication',async t=>{
  const f=await importFixture(t);f.faults.failTokens=true;
  const importer=new OfficeImporter(f.ctx,{clone:f.clone}),p=prepare(importer);p.start();
  assert.equal((await importer.wait(p.id)).state,'rolled-back');empty(f);
});

test('normal provisioning failures still disable the account login',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone}),p=prepare(importer);p.start();await importer.wait(p.id);
  f.faults.failTokens=true;
  const result=await assignForge('dddddddddddd',f.building.list()[0],{tenure:'permanent',role:'operator'});
  assert.ok(result.error);assert.equal(f.users.get(result.username!)?.prohibit_login,true);
});

test('the update gate counts running and queued import operations and releases them after compensation',async t=>{
  const f=await importFixture(t),importer=officeImporter(f.ctx);let release!:()=>void;
  const held=new Promise<void>(r=>release=r),fetchOriginal=globalThis.fetch;
  t.mock.method(globalThis,'fetch',async(input:any,init:any)=>{if(String(input).endsWith('/repos/'+p.preview.repository)){await held;}return fetchOriginal(input,init);});
  const p=prepare(importer);p.start();
  const old=process.env.AOP_RELEASE_PROBE;process.env.AOP_RELEASE_PROBE='x'.repeat(64);t.after(()=>{if(old===undefined)delete process.env.AOP_RELEASE_PROBE;else process.env.AOP_RELEASE_PROBE=old;});
  let value:any;
  const res={writeHead(){return this;},end(text:string){value=JSON.parse(text);}};
  await updateActivity.handle(f.ctx,{req:{method:'GET',headers:{'x-office-probe':'x'.repeat(64)}},res} as any);
  assert.ok(value.busy>=1);assert.equal(officeImportActivity(f.ctx),1);
  importer.cancel(p.id);release();await importer.wait(p.id);assert.equal(officeImportActivity(f.ctx),0);empty(f);
});

test('recovery records its active work so retry cannot schedule a second concurrent cleanup',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{
    if(j.stage==='agent-1'){f.faults.deleteRepository=true;throw Error('interrupted');}
  }}),p=prepare(importer);p.start();await importer.wait(p.id);f.faults.deleteRepository=false;
  const recovered=new OfficeImporter(f.ctx,{clone:f.clone}),promise=recovered.recover();
  assert.equal(recovered.activity(),1);recovered.retry(p.id);await promise;assert.equal(recovered.activity(),0);empty(f);
});

test('late direct SQL edits are checked again inside the final delete transaction',async t=>{
  const f=await importFixture(t),discard=f.building.discardImport.bind(f.building);
  f.building.discardImport=(def,expected)=>{
    const db=openConfiguration(f.data);try{db.prepare('UPDATE agent_settings SET prompt=? WHERE agent_id=(SELECT id FROM agents WHERE office_id=? LIMIT 1)').run('external late edit',def.id);}finally{db.close();}
    discard(def,expected);
  };
  const importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{if(j.stage==='registered')throw Error('interrupted');}}),p=prepare(importer);p.start();
  assert.equal((await importer.wait(p.id)).state,'cleanup-required');
  const db=openConfiguration(f.data);try{assert.equal((db.prepare('SELECT count(*) n FROM agent_settings WHERE prompt=?').get('external late edit') as any).n,1);}finally{db.close();}
});

for(const amend of [false,true])test('external Git content before initialization is retained '+(amend?'in a replacement root':'in a new commit'),async t=>{
  const f=await importFixture(t),original=globalThis.fetch;
  t.mock.method(globalThis,'fetch',async(input:any,init:any)=>{
    const response=await original(input,init);
    if(init?.method==='POST'&&String(input).endsWith('/orgs/uffici/repos')){
      const seed=path.join(f.root,'seed');writeFileSync(path.join(seed,'external.md'),'Preserve this content');
      const git=(...args:string[])=>execFileSync('git',['-C',seed,...args],{stdio:'ignore'});
      git('add','.');git('-c','user.name=External','-c','user.email=external@office.invalid','-c','commit.gpgsign=false','commit',...(amend?['--amend']:[]),'-m','External commit');
    }
    return response;
  });
  const importer=new OfficeImporter(f.ctx,{clone:f.clone}),p=prepare(importer);p.start();assert.equal((await importer.wait(p.id)).state,'cleanup-required');assert.equal(f.repos.size,1);
  assert.equal(f.calls.some(c=>c.method==='DELETE'&&c.url==='/repos/'+p.preview.repository),false);
});

test('a legacy null-appearance package remains compensable after SQL registration',async t=>{
  const f=await importFixture(t),payload=portable();payload.agents.forEach(a=>a.appearance=null);
  const importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{if(j.stage==='registered')throw Error('interrupted');}}),p=prepare(importer,payload);
  p.start();assert.equal((await importer.wait(p.id)).state,'rolled-back');empty(f);
});

test('the atomic writer never unlinks a temporary file it did not create',async t=>{
  const f=await importFixture(t),id=randomUUID(),target=path.join(f.root,'settings.json'),temp=target+'.'+id+'.tmp';writeFileSync(temp,'external');
  assert.throws(()=>atomicConfigurationFile(target,Buffer.from('new'),id),(e:any)=>e.code==='EEXIST');assert.equal(readFileSync(temp,'utf8'),'external');
});

test('updater drain blocks new imports and cleanup, preserves idempotency, and expires safely',async t=>{
  const f=await importFixture(t),importer=officeImporter(f.ctx),p=prepare(importer);
  drainOfficeImports(f.ctx,true);assert.throws(p.start,/Aggiornamento/);assert.deepEqual(importer.list(),[]);
  drainOfficeImports(f.ctx,false);
  const broken=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{if(j.stage==='agent-1'){f.faults.deleteRepository=true;throw Error('interrupted');}}}),q=prepare(broken);
  q.start();await broken.wait(q.id);assert.equal(broken.status(q.id).state,'cleanup-required');
  drainOfficeImports(f.ctx,true);assert.throws(()=>broken.retry(q.id),/Aggiornamento/);assert.throws(()=>broken.cancel(q.id),/Aggiornamento/);
  assert.equal(q.start().id,q.id);
  const now=Date.now();t.mock.method(Date,'now',()=>now+31000);f.faults.deleteRepository=false;
  broken.retry(q.id);await broken.wait(q.id);empty(f);
});

test('a cleanup waiting behind Forgejo work exposes rolling-back without losing its resource stage',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone,checkpoint:async j=>{if(j.stage==='agent-1'){f.faults.deleteRepository=true;throw Error('interrupted');}}}),p=prepare(importer);
  p.start();await importer.wait(p.id);f.faults.deleteRepository=false;
  let release!:()=>void,started!:()=>void;const held=new Promise<void>(r=>release=r),ready=new Promise<void>(r=>started=r);
  const blocker=serializeForge(async()=>{started();await held;});await ready;
  const state=importer.retry(p.id);assert.equal(state.state,'rolling-back');assert.equal(state.stage,'agent-1');
  release();await blocker;await importer.wait(p.id);empty(f);
});

test('portable validation and protected rows share one snapshot despite a concurrent direct writer',async t=>{
  const f=await importFixture(t),importer=new OfficeImporter(f.ctx,{clone:f.clone}),p=prepare(importer);p.start();await importer.wait(p.id);
  const def=f.building.list()[0],db=openConfiguration(f.data);let snapshot='';
  try {db.transaction(()=>{
    const before=readPortableOfficeSnapshot(db,def.id,{provider:'codex'});
    const writer=openConfiguration(f.data);try{writer.prepare('UPDATE agent_settings SET prompt=? WHERE agent_id=?').run('Concurrent edit',readImports(f.data)[0].workerIds[0]);}finally{writer.close();}
    assert.deepEqual(readPortableOfficeSnapshot(db,def.id,{provider:'codex'}),before);snapshot=officeImportRows(db,def.id);
  }).deferred();}finally{db.close();}
  assert.throws(()=>f.building.discardImport(def,snapshot),/cambiata/);
  assert.equal(readPortableOffice(f.data,def.id,{provider:'codex'}).agents[0].initialInstructions,'Concurrent edit');
});

test('unbound import retains prompts and policy without provisioning, binding or activating anything',async t=>{
  const f=await importFixture(t), importer=new OfficeImporter(f.ctx), o=portable();
  o.formatVersion=2;
  o.profile={mode:'controlled',runtime:'codex-docker',contract:1,repository:'manual',publication:'verified-git-target',
    roles:{'agent-1':'chief','agent-2':'editor','agent-3':'writer'},sharedLogin:{'agent-1':true,'agent-2':false,'agent-3':true},
    policy:{id:'docs',revision:4,guidance:'Regole di prova – 東京',required:['analysis','editing'],publication:'verified-git-target',
      documentation:{version:1,allowed:['wiki/'],sources:[],protected:['wiki/private/'],reviewers:{writing:1,analysis:1,editing:1},maxFiles:8,maxFileBytes:2048,maxTotalBytes:8192}}};
  o.agents[0].initialInstructions='Ruolo precedente VM999';
  const id=randomUUID(),bytes=createOfficePackage(o,source),p=importer.preview(bytes,id);
  assert.equal(p.repository,'');assert.deepEqual(p.profile,o.profile);assert.match(p.warnings.join(' '),/riferimenti locali/);
  const input={officeName:p.officeName,agentNames:{}};
  assert.throws(()=>importer.start(bytes,id,{...input,createPrivateRepository:true},p.confirmation,'admin'),/Anteprima/);
  importer.start(bytes,id,input,p.confirmation,'admin');
  const job=await importer.wait(id);assert.equal(job.state,'completed');assert.equal(job.repository,undefined);
  assert.deepEqual(readPortableOffice(f.data,job.floorId!,{provider:'codex'}),o);
  const settings=importer.importedSettings(id);
  assert.deepEqual(settings.profile,o.profile);
  assert.deepEqual(settings.agents.map(a=>a.id),readImports(f.data)[0].workerIds);
  assert.equal(f.calls.length,0);assert.deepEqual(f.store.snapshot().bindings,[]);
  const original=process.env.AGENT_OFFICE_REQUESTS_CONFIG, config=path.join(f.data,'test-profile.json'),executionFile=path.join(f.data,'test-roles.json');
  const journal=readImports(f.data)[0];
  const office=job.floorId!;
  writeFileSync(executionFile,JSON.stringify(journal.workerIds.map((id,i)=>({id,office,role:o.profile!.roles['agent-'+(i+1)]}))));
  writeFileSync(config,JSON.stringify({instance:'instance-local',mode:'controlled',executionFile,offices:[{
    id:office,server:'private-host',provider:'forgejo',repositoryId:123,repository:'private/repository',policy:{...o.profile.policy,
      approved:true,documentation:{...o.profile.policy!.documentation,target:'private-target'}}}]}));
  try{
    process.env.AGENT_OFFICE_REQUESTS_CONFIG=config;
    assert.deepEqual(readPortableOffice(f.data,office,{provider:'codex'}),o);
  }finally{if(original===undefined)delete process.env.AGENT_OFFICE_REQUESTS_CONFIG;else process.env.AGENT_OFFICE_REQUESTS_CONFIG=original;}
  for(const key of ['target','approved','server','token','repositoryId']){
    const bad=structuredClone(o);Object.assign(bad.profile!.policy!.documentation!,{[key]:'local'});
    assert.throws(()=>createOfficePackage(bad,source));
  }
});
test('unbound import recovery never calls Forgejo, even after registry attach',async t=>{
  const f=await importFixture(t);
  const i=new OfficeImporter(f.ctx,{checkpoint:async j=>{if(j.stage==='registered')throw Error('interrupt');}});
  const bytes=createOfficePackage(portable(),source),id=randomUUID(),p=i.preview(bytes,id);
  i.start(bytes,id,{officeName:p.officeName,agentNames:{}},p.confirmation,'admin');
  assert.equal((await i.wait(id)).state,'rolled-back');empty(f);assert.equal(f.calls.length,0);
});
