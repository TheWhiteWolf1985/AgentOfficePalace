import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { officePackagesRoute } from '../src/server/http/routes/office-packages.js';
import { OfficeImporter } from '../src/server/office-package-import.js';
import { createOfficePackage } from '../src/server/office-package-format.js';
import { readPortableOffice } from '../src/server/office-package-export.js';
import { readImports, pendingImportFloors } from '../src/server/office-import-journal.js';
import { openConfiguration } from '../src/server/floor-registry.js';
import { portable, importFixture } from './support/office-import.js';

const source={version:'0.1.341',release:null,commit:'b'.repeat(40)};
function prepare(importer:OfficeImporter,payload=portable()) {
  const bytes=createOfficePackage(payload,source),id=randomUUID(),preview=importer.preview(bytes,id);
  const options={officeName:preview.officeName,agentNames:Object.fromEntries(preview.agents.map(a=>[a.key,a.name]))};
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
  assert.deepEqual(actual,expected);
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
