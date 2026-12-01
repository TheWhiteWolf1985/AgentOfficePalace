import { legacyOfficeColumns } from './helpers/configuration-schema.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgentRegistry, type WorkerSnapshot } from '../src/server/agent-registry.js';
import { FloorRegistry } from '../src/server/floor-registry.js';

function fixture(t:{after(fn:()=>void):void},schema3=false) {
 const root=mkdtempSync(path.join(tmpdir(),'aop-settings-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const data=path.join(root,'data');mkdirSync(data);
 const defs=['docs','marketing'].map(id=>({id,name:id,dir:path.join(root,id),palette:0,addedBy:'Fixture',addedAt:1}));
 const initial:WorkerSnapshot={id:'aabbccddeeff',name:'Pixel',deskId:'desk-1',kind:'agent',provider:'codex',model:'gpt-6.1-terra',effort:'high',prompt:'Initial instructions',color:'#112233',
  appearance:{model:'female',hairstyle:'bun',colors:{skin:'#c29b79',bow:'#abcdef'}},sessionId:'fixture-session-private',hookToken:'fixture-hook-private',runtime:'docker',paused:true,sharedCodexLogin:true,containerEngine:{model:'old-model',effort:'low'}};
 const file=(i=0)=>path.join(defs[i].dir,'.agent-office/workers.json');
 for(let i=0;i<2;i++){mkdirSync(path.dirname(file(i)),{recursive:true});writeFileSync(file(i),JSON.stringify([{...initial,id:i?'112233445566':initial.id,name:i?'Nova':'Pixel'}]));}
 writeFileSync(path.join(data,'floors.json'),JSON.stringify(defs));new FloorRegistry(data).read();
 const sql=<T>(fn:(db:Database.Database)=>T):T=>{const db=new Database(path.join(data,'configuration.sqlite3'));db.pragma('foreign_keys=ON');try{return fn(db);}finally{db.close();}};
 if(schema3)sql(db=>{legacyOfficeColumns(db);db.exec('DROP TABLE agent_settings; DELETE FROM schema_migrations WHERE version=4; PRAGMA user_version=3');});
 const store=(i=0)=>new AgentRegistry(data,defs[i].id);
 return{root,data,defs,initial,file,sql,store};
}

test('schema3 settings migrate once with exact recovery source and unchanged runtime/session data',t=>{
 const f=fixture(t,true),bytes=readFileSync(f.file()),before=f.sql(db=>db.prepare('SELECT * FROM agents ORDER BY id').all());
 const rows=f.store().load();for(const key of ['provider','model','effort','prompt','color','appearance','sessionId','hookToken','containerEngine'])assert.deepEqual(rows[0][key],f.initial[key]);
 assert.deepEqual(readFileSync(f.file()),bytes);assert.deepEqual(f.sql(db=>db.prepare('SELECT * FROM agents ORDER BY id').all()),before);
 f.sql(db=>{assert.equal(db.pragma('user_version',{simple:true}),7);assert.equal((db.prepare('SELECT count(*) n FROM agent_settings').get() as {n:number}).n,2);assert.deepEqual(db.pragma('foreign_key_check'),[]);});
 f.store().load();assert.equal(f.sql(db=>(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=4').get() as {n:number}).n),1);
 const copy=f.sql(db=>db.serialize());assert.equal(copy.includes(Buffer.from('fixture-hook-private')),false);assert.equal(copy.includes(Buffer.from('fixture-session-private')),false);
});

test('settings save to SQL, runtime keeps references, and the next load ignores stale JSON settings',t=>{
 const f=fixture(t),s=f.store(),rows=s.load();rows[0].model='new-model';rows[0].effort='low';rows[0].prompt='New instructions';rows[0].color='#ABCDEF';rows[0].appearance={model:'male',hairstyle:'bald',colors:{shirt:'#123456'}};s.save(rows);
 let loaded=f.store().load();for(const key of ['model','effort','prompt','color','appearance'])assert.deepEqual(loaded[0][key],rows[0][key]);
 const runtime=JSON.parse(readFileSync(f.file(),'utf8'));for(const key of ['provider','model','effort','prompt','color','appearance'])assert.equal(key in runtime[0],false,key);
 assert.equal(runtime[0].sessionId,f.initial.sessionId);assert.deepEqual(runtime[0].containerEngine,f.initial.containerEngine);
 runtime[0].model='stale-model';runtime[0].appearance={model:'female'};writeFileSync(f.file(),JSON.stringify(runtime));loaded=f.store().load();assert.equal(loaded[0].model,'new-model');assert.deepEqual(loaded[0].appearance,rows[0].appearance);
});

test('clearing optional settings records inherited defaults without resurrecting cached values',t=>{
 const f=fixture(t),s=f.store(),rows=s.load();for(const key of ['provider','model','effort','prompt','color','appearance'])delete rows[0][key];s.save(rows);
 const raw=JSON.parse(readFileSync(f.file(),'utf8'));Object.assign(raw[0],f.initial);writeFileSync(f.file(),JSON.stringify(raw));
 const loaded=f.store().load()[0];for(const key of ['provider','model','effort','prompt','color','appearance'])assert.equal(loaded[key],undefined,key);
});

test('runtime-only saves do not advance settings revisions or change desired models to the active engine',t=>{
 const f=fixture(t),s=f.store(),rows=s.load(),before=f.sql(db=>db.prepare('SELECT * FROM agent_settings ORDER BY agent_id').all());rows[0].activity='Working';rows[0].containerEngine={model:'active-model',effort:'medium'};s.save(rows);
 assert.deepEqual(f.sql(db=>db.prepare('SELECT * FROM agent_settings ORDER BY agent_id').all()),before);assert.equal(f.store().load()[0].model,f.initial.model);
});

test('settings-only stale writers conflict while another office remains independent',t=>{
 const f=fixture(t),a=f.store(),b=f.store(),c=f.store(1),ar=a.load(),br=b.load(),cr=c.load();ar[0].prompt='First writer';a.save(ar);br[0].color='#ffffff';assert.throws(()=>b.save(br),/cambiata/);
 cr[0].effort='low';c.save(cr);assert.equal(f.store().load()[0].prompt,'First writer');assert.equal(f.store(1).load()[0].effort,'low');
});

test('invalid configuration fails before either store is changed',t=>{
 const f=fixture(t),s=f.store(),rows=s.load(),before=readFileSync(f.file());
 for(const change of [{provider:'unknown'},{model:'--unsafe'},{effort:'ultra'},{prompt:'x'.repeat(20001)},{prompt:42},{color:'red'},{appearance:{model:'unsupported'}}]) {
  assert.throws(()=>s.save([{...rows[0],...change}]),/non valide/);assert.deepEqual(readFileSync(f.file()),before);
 }
 assert.equal(f.store().load()[0].model,f.initial.model);
});

test('failed settings commit after writing runtime rolls back both stores and permits retry',t=>{
 const f=fixture(t),s=f.store(),rows=s.load(),before=readFileSync(f.file());rows[0].model='must-retry';rows[0].sessionId='new-session';
 f.sql(db=>db.exec("CREATE TRIGGER reject_settings_commit BEFORE UPDATE OF agents_revision ON offices BEGIN SELECT RAISE(ABORT,'injected settings failure'); END"));
 assert.throws(()=>s.save(rows),/injected settings failure/);assert.deepEqual(readFileSync(f.file()),before);assert.equal(f.store().load()[0].model,f.initial.model);
 f.sql(db=>db.exec('DROP TRIGGER reject_settings_commit'));s.save(rows);assert.equal(f.store().load()[0].model,'must-retry');assert.equal(f.store().load()[0].sessionId,'new-session');
});

test('one-to-one settings and FK restricts prevent incomplete or orphaned agents',t=>{
 const f=fixture(t);f.sql(db=>{assert.throws(()=>db.prepare('DELETE FROM agents WHERE id=?').run(f.initial.id),/FOREIGN KEY/);assert.throws(()=>db.exec("INSERT INTO agent_settings(agent_id,revision) VALUES('absent',1)"),/FOREIGN KEY/);db.prepare('DELETE FROM agent_settings WHERE agent_id=?').run(f.initial.id);});
 assert.throws(()=>f.store().load(),/non coerenti/);
 const registry=new FloorRegistry(f.data);registry.read();registry.write(f.defs);assert.throws(()=>f.store().load(),/non coerenti/,'unrelated floor writes cannot replace missing settings with defaults');
});

test('detaching exports latest settings and deletes child rows explicitly before reattachment',t=>{
 const f=fixture(t),s=f.store(),rows=s.load();rows[0].model='latest-model';rows[0].prompt='Latest';s.save(rows);
 const r=new FloorRegistry(f.data);r.read();r.write([f.defs[1]]);assert.equal(JSON.parse(readFileSync(f.file(),'utf8'))[0].model,'latest-model');assert.equal(f.sql(db=>(db.prepare('SELECT count(*) n FROM agent_settings').get() as {n:number}).n),1);
 r.write(f.defs);assert.equal(f.store().load()[0].model,'latest-model');assert.equal(f.store().load()[0].prompt,'Latest');
});

test('malformed schema3 settings roll back only migration4 and preserve the original source',t=>{
 const f=fixture(t,true),source=JSON.parse(readFileSync(f.file(),'utf8'));source[0].effort='invalid';const bytes=JSON.stringify(source);writeFileSync(f.file(),bytes);
 assert.throws(()=>f.store().load(),/non valide/);assert.equal(readFileSync(f.file(),'utf8'),bytes);f.sql(db=>{assert.equal(db.pragma('user_version',{simple:true}),3);assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='agent_settings'").get(),undefined);});
});

test('migration4 checksum is checked independently and unknown schema remains protected',t=>{
 const f=fixture(t);f.sql(db=>db.prepare('UPDATE schema_migrations SET checksum=? WHERE version=4').run('0'.repeat(64)));assert.throws(()=>f.store().load(),/non riconosciuta/);
 assert.ok(existsSync(f.file()));
});
