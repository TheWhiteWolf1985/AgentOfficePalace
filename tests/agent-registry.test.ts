import { legacyOfficeColumns } from './helpers/configuration-schema.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgentRegistry, type WorkerSnapshot } from '../src/server/agent-registry.js';
import { FloorRegistry } from '../src/server/floor-registry.js';
import { Building } from '../src/server/building.js';
import { WorkerManager } from '../src/server/workers/manager.js';
import { Ledger } from '../src/server/usage.js';

type TestContext={after(fn:()=>void):void};
function fixture(t:TestContext,defer=false) {
 const root=mkdtempSync(path.join(tmpdir(),'aop-agents-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const data=path.join(root,'configuration');mkdirSync(data);
 const defs=['docs','marketing'].map((id,i)=>({id,name:id,dir:path.join(root,id),palette:i,addedBy:'Fixture',addedAt:i}));
 const initial:WorkerSnapshot[][]=defs.map((d,i)=>(i?['Nova']:['Pixel','Byte']).map((name,n)=>({id:(i?'cc':'aa')+String(i?n+1:2-n).padStart(10,'0'),deskId:'desk-'+(n+1),name,kind:'agent',provider:'codex',runtime:'docker',sharedCodexLogin:true,createdBy:'Fixture',createdAt:n+1,
  color:'#112233',model:'gpt-6.1-terra',effort:'high',prompt:'Preserve instructions',sessionId:'session-'+name,paused:true,appearance:{model:'male',hairstyle:'short',colors:{skin:'#c29b79'}},owner:'owner-'+i,hookToken:'fixture-hook-token'})));
 const file=(i=0)=>path.join(defs[i].dir,'.agent-office','workers.json');
 for(const [i,d] of defs.entries()){mkdirSync(path.dirname(file(i)),{recursive:true});writeFileSync(file(i),JSON.stringify(initial[i]));}
 writeFileSync(path.join(data,'floors.json'),JSON.stringify(defs));
 const registry=new FloorRegistry(data);if(!defer)registry.read();
 const sql=<T>(fn:(db:Database.Database)=>T):T=>{const db=new Database(path.join(data,'configuration.sqlite3'));db.pragma('foreign_keys=ON');try{return fn(db);}finally{db.close();}};
 const store=(i=0)=>new AgentRegistry(data,defs[i].id);
 return {root,data,defs,initial,file,registry,sql,store};
}
function pending(file:string){return path.join(path.dirname(file),'workers.pending.json');}

test('agents migrate without moving settings, credentials or session data into SQLite',t=>{
 const f=fixture(t);const original=readFileSync(f.file());
 const loaded=f.store().load();assert.equal(loaded.length,2);
 assert.deepEqual(loaded[0].assignment,{role:'operator',tenure:'temporary'});
 for(const key of ['name','deskId','createdAt','owner','prompt','model','effort','sessionId','sharedCodexLogin','hookToken'])assert.deepEqual(loaded[0][key],f.initial[0][0][key]);
 assert.deepEqual(readFileSync(f.file()),original,'migration does not rewrite the runtime snapshot');
 f.sql(db=>{assert.equal(db.pragma('user_version',{simple:true}),7);assert.equal((db.prepare('SELECT count(*) n FROM agents').get() as {n:number}).n,3);
  const columns=(db.pragma('table_info(agents)') as {name:string}[]).map(r=>r.name);
  for(const name of ['model','effort','prompt','sessionId','password','token','hookToken'])assert.equal(columns.includes(name),false,name);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);
 });
});

test('renaming and moving a desk commit identity while preserving the independent settings snapshot',t=>{
 const f=fixture(t),s=f.store(),rows=s.load();rows[0].name='Ｐｉｘｅｌ nuovo';rows[0].deskId='desk-4';rows[0].model='chosen-model';s.save(rows);
 const restored=f.store().load();assert.equal(restored[0].name,'Pixel nuovo');assert.equal(restored[0].deskId,'desk-4');assert.equal(restored[0].model,'chosen-model');
 const runtime=JSON.parse(readFileSync(f.file(),'utf8'));
 for(const key of ['name','deskId','kind','createdBy','createdAt','assignment','owner'])assert.equal(key in runtime[0],false,key);
 assert.equal(runtime[0].sessionId,'session-Pixel');assert.equal(existsSync(pending(f.file())),false);
});

test('legacy Forgejo assignments are imported without copying secrets or changing access files',t=>{
 const f=fixture(t,true),runtime=path.join(f.root,'runtime'),before=process.env.AGENT_OFFICE_CODEX_RUNTIME;
 process.env.AGENT_OFFICE_CODEX_RUNTIME=runtime;
 t.after(()=>{if(before===undefined)delete process.env.AGENT_OFFICE_CODEX_RUNTIME;else process.env.AGENT_OFFICE_CODEX_RUNTIME=before;});
 mkdirSync(path.join(runtime,'forgejo-identities'),{recursive:true});
 const id=f.initial[0][0].id,file=path.join(runtime,'forgejo-identities',id+'.json');
 f.initial[0][0].deskId='chief-desk';writeFileSync(f.file(),JSON.stringify(f.initial[0]));
 const bytes=Buffer.from(JSON.stringify({id,floor:'docs',role:'chief',tenure:'permanent',status:'ready',login:'aop-'+id,issuer:'http://127.0.0.1:1234',userId:1,teamId:1,tokenId:1,repository:'uffici/Docs',repositoryId:1,password:'fixture-secret-never-in-sql',secret:'fixture-token-never-in-sql'}));
 writeFileSync(file,bytes);f.registry.read();
 assert.deepEqual(f.store().load()[0].assignment,{role:'chief',tenure:'permanent'});
 assert.deepEqual(readFileSync(file),bytes);
 const db=readFileSync(path.join(f.data,'configuration.sqlite3'));
 assert.equal(db.includes(Buffer.from('fixture-secret-never-in-sql')),false);
 assert.equal(db.includes(Buffer.from('fixture-token-never-in-sql')),false);
});

test('runtime-only saves do not advance configuration revisions',t=>{
 const f=fixture(t),s=f.store(),rows=s.load();
 const before=f.sql(db=>db.prepare('SELECT id,revision FROM agents ORDER BY id').all());
 const revision=f.sql(db=>db.prepare("SELECT agents_revision n FROM offices WHERE id='docs'").get());
 rows[0].activity='New runtime activity';s.save(rows);
 assert.deepEqual(f.sql(db=>db.prepare('SELECT id,revision FROM agents ORDER BY id').all()),before);
 assert.deepEqual(f.sql(db=>db.prepare("SELECT agents_revision n FROM offices WHERE id='docs'").get()),revision);
 assert.equal(f.store().load()[0].activity,'New runtime activity');
});

test('global normalized names, foreign offices and duplicate desk ownership are enforced transactionally',t=>{
 const f=fixture(t),s=f.store(1),rows=s.load(),before=readFileSync(f.file(1));rows[0].name=' ＰＩＸＥＬ ';
 assert.throws(()=>s.save(rows),/UNIQUE/);assert.deepEqual(readFileSync(f.file(1)),before);
 const a=f.store(),both=a.load();both[1].deskId=both[0].deskId;assert.throws(()=>a.save(both),/UNIQUE/);
 const other={...f.store(1).load()[0],deskId:'desk-8'};assert.throws(()=>a.save([...a.load(),other]),/altro piano/);
 assert.equal(f.store().load().length,2);assert.equal(existsSync(pending(f.file())),false);
});

test('seat and name swaps stay atomic and a chief slot cannot be duplicated',t=>{
 const f=fixture(t),s=f.store(),rows=s.load();
 [rows[0].deskId,rows[1].deskId]=[rows[1].deskId,rows[0].deskId];[rows[0].name,rows[1].name]=[rows[1].name,rows[0].name];s.save(rows);
 assert.equal(f.store().load()[0].deskId,'desk-2');
 rows[0].assignment={role:'chief',tenure:'temporary'};rows[0].deskId='chief-desk';s.save(rows);
 rows[1].assignment={role:'chief',tenure:'temporary'};rows[1].deskId='chief-desk';assert.throws(()=>s.save(rows),/UNIQUE/);
 assert.equal((f.store().load()[0].assignment as {role:string}).role,'chief');
});

test('stale same-office writers are rejected and other offices save independently',t=>{
 const f=fixture(t),a=f.store(),b=f.store(),c=f.store(1),ar=a.load(),br=b.load(),cr=c.load();
 ar[0].name='First';a.save(ar);br[0].name='Stale';assert.throws(()=>b.save(br),/cambiata/);
 cr[0].name='Independent';c.save(cr);assert.equal(f.store().load()[0].name,'First');assert.equal(f.store(1).load()[0].name,'Independent');
});

test('SQL failure after the JSON write restores both stores and leaves the writer reusable',t=>{
 const f=fixture(t),s=f.store(),rows=s.load(),before=readFileSync(f.file());rows[0].name='Fail';rows[0].model='must-not-stick';
 f.sql(db=>db.exec("CREATE TRIGGER reject_agent_commit BEFORE UPDATE OF agents_revision ON offices BEGIN SELECT RAISE(ABORT,'injected commit failure'); END"));
 assert.throws(()=>s.save(rows),/injected commit failure/);assert.deepEqual(readFileSync(f.file()),before);assert.equal(f.store().load()[0].name,'Pixel');
 assert.equal(existsSync(pending(f.file())),false);f.sql(db=>db.exec('DROP TRIGGER reject_agent_commit'));s.save(rows);assert.equal(f.store().load()[0].name,'Fail');
});

for(const committed of [false,true])test('process interruption '+(committed?'after commit keeps new state':'before commit restores previous state'),t=>{
 const f=fixture(t),before=readFileSync(f.file());
 const script=`import fs from 'node:fs';import{syncBuiltinESMExports}from'node:module';
 const old=fs.${committed?'unlinkSync':'renameSync'};
 fs.${committed?'unlinkSync':'renameSync'}=(...a)=>{${committed?"if(String(a[0]).endsWith('workers.pending.json'))process.exit(42);return old(...a);":"const r=old(...a);if(String(a[1]).endsWith('workers.json'))process.exit(41);return r;"}};
 syncBuiltinESMExports();const{AgentRegistry}=await import('./src/server/agent-registry.ts');const s=new AgentRegistry(process.argv[1],'docs');const rows=s.load();rows[0].name='After crash';rows[0].model='new-model';s.save(rows);`;
 const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script,f.data],{cwd:process.cwd(),encoding:'utf8'});
 assert.equal(child.status,committed?42:41,child.stderr);assert.ok(existsSync(pending(f.file())));
 const restored=f.store().load();assert.equal(restored[0].name,committed?'After crash':'Pixel');assert.equal(restored[0].model,committed?'new-model':'gpt-6.1-terra');
 if(!committed)assert.deepEqual(readFileSync(f.file()),before);
 assert.equal(existsSync(pending(f.file())),false);
});

test('unexpected external journal state is retained without overwriting user files',t=>{
 const f=fixture(t),before=readFileSync(f.file());
 writeFileSync(pending(f.file()),JSON.stringify({base:1,next:2,before:before.toString('base64'),after:createHash('sha256').update('expected').digest('hex')}));
 writeFileSync(f.file(),'external');assert.throws(()=>f.store().load(),/modificato esternamente/);
 assert.equal(readFileSync(f.file(),'utf8'),'external');assert.ok(existsSync(pending(f.file())));
});

test('SQLite is authoritative for identity while missing runtime snapshots fail closed',t=>{
 const f=fixture(t),raw=JSON.parse(readFileSync(f.file(),'utf8'));raw[0].name='Untrusted';raw[0].deskId='chief-desk';raw[0].assignment={role:'chief',tenure:'permanent'};writeFileSync(f.file(),JSON.stringify(raw));
 assert.equal(f.store().load()[0].name,'Pixel');assert.equal(f.store().load()[0].deskId,'desk-1');
 assert.deepEqual(f.store().load()[0].assignment,{role:'operator',tenure:'temporary'});
 unlinkSync(f.file());assert.throws(()=>f.store().load(),/non coerente/);
 assert.equal(f.sql(db=>(db.prepare('SELECT count(*) n FROM agents').get() as {n:number}).n),3);
});

test('malformed legacy workers cannot silently produce an empty migrated office',t=>{
 const f=fixture(t,true);writeFileSync(f.file(),'{broken');assert.throws(()=>f.registry.read());
 assert.equal(readFileSync(f.file(),'utf8'),'{broken');f.sql(db=>{assert.equal(db.pragma('user_version',{simple:true}),2);assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='agents'").get(),undefined);});
});

test('detaching and reattaching keeps latest identities, settings and late session writes',t=>{
 const f=fixture(t),s=f.store(),rows=s.load();rows[0].name='Retained';s.save(rows);
 const r=new FloorRegistry(f.data);r.read();r.write([f.defs[1]]);
 assert.equal(JSON.parse(readFileSync(f.file(),'utf8'))[0].name,'Retained');
 rows[0].activity='Late close';s.save(rows);
 r.write(f.defs);const restored=f.store().load();assert.equal(restored[0].name,'Retained');assert.equal(restored[0].activity,'Late close');assert.equal(restored[0].sessionId,'session-Pixel');
});

test('moving an office preserves registered identities and closing old managers cannot overwrite the new workspace',t=>{
 const f=fixture(t),old=f.store(),rows=old.load();const moved=path.join(f.root,'moved');cpSync(f.defs[0].dir,moved,{recursive:true});
 const r=new FloorRegistry(f.data);r.read();r.write([{...f.defs[0],dir:moved},f.defs[1]]);
 rows[0].model='late-old-copy';old.save(rows);
 assert.equal(f.store().load()[0].model,'gpt-6.1-terra');assert.equal(JSON.parse(readFileSync(f.file(),'utf8'))[0].model,'late-old-copy');
});

test('registered WorkerManager creation, configuration and deletion use the SQL store',async t=>{
 const f=fixture(t),updates:string[]=[],book=new Ledger(path.dirname(f.file()),{pauseHiring:false},()=>{},()=>{});
 const building=new Building(f.data,f.root);
 const manager=new WorkerManager(f.defs[0].dir,path.dirname(f.file()),process.execPath,[],{url:'http://127.0.0.1:1',token:''},
  {update:w=>updates.push(w.name),remove(){},data(){},screen(){},toast(){}},book,undefined,undefined,undefined,undefined,()=>building.agentNames(),f.store());
 try {
 (manager as unknown as {launch():void}).launch=()=>{};
 const worker=manager.spawn('desk-3','Fixture',undefined,false,'agent','custom');assert.equal(typeof worker,'object');if(typeof worker==='string')return;
 assert.ok(f.store().load().some(w=>w.id===worker.id));worker.status='idle';
  await manager.configure(worker.id,{name:'Configured',color:'#112233',deskId:'desk-4',provider:'custom'});
  assert.equal(f.store().load().find(w=>w.id===worker.id)?.name,'Configured');
  const sameInfo=manager.get(worker.id);
  f.sql(db=>db.exec("CREATE TRIGGER reject_configure BEFORE UPDATE OF agents_revision ON offices BEGIN SELECT RAISE(ABORT,'injected configuration failure'); END"));
  await assert.rejects(manager.configure(worker.id,{name:'Must fail',color:'#112233',deskId:'desk-5',provider:'custom'}),/injected configuration failure/);
  assert.equal(manager.get(worker.id),sameInfo);assert.equal(sameInfo?.name,'Configured');assert.equal(sameInfo?.deskId,'desk-4');
  f.sql(db=>db.exec('DROP TRIGGER reject_configure'));
  assert.equal((await manager.kill(worker.id)).error,undefined);assert.equal(f.store().load().some(w=>w.id===worker.id),false);
 } finally {manager.shutdown(true);}
});

test('symlink worker sources are refused without reading them as configuration',{skip:process.platform==='win32'?'Requires Windows symlink privilege; tested on Debian':false},t=>{
 const f=fixture(t,true);unlinkSync(f.file());const outside=path.join(f.root,'outside.json');writeFileSync(outside,'[]');symlinkSync(outside,f.file());
 assert.throws(()=>f.registry.read(),/non valido/);assert.equal(readFileSync(outside,'utf8'),'[]');
});

test('an inaccessible source is not mistaken for an empty office',{skip:process.platform==='win32'||process.getuid?.()===0?'POSIX permissions are exercised as the Debian application user':false},t=>{
 const f=fixture(t),dir=path.dirname(f.file()),mode=statSync(dir).mode&0o777;
 f.sql(db=>{legacyOfficeColumns(db);db.exec('DROP TABLE agent_settings; DELETE FROM schema_migrations WHERE version=4; DROP TABLE agents; ALTER TABLE offices DROP COLUMN agents_revision; DELETE FROM schema_migrations WHERE version=3; PRAGMA user_version=2');});
 try{chmodSync(dir,0);assert.throws(()=>new FloorRegistry(f.data).read(),/EACCES/);}
 finally{chmodSync(dir,mode);}
 f.sql(db=>assert.equal(db.pragma('user_version',{simple:true}),2));
 assert.deepEqual(JSON.parse(readFileSync(f.file(),'utf8')),f.initial[0]);
});
