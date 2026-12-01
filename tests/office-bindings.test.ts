import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FloorRegistry } from '../src/server/floor-registry.js';
import { AgentRegistry } from '../src/server/agent-registry.js';
import { migrateOfficeBindings } from '../src/server/office-bindings.js';
import { legacyOfficeColumns } from './helpers/configuration-schema.js';

function fixture(t:{after(fn:()=>void):void},schema4=false) {
 const root=mkdtempSync(path.join(tmpdir(),'aop-bindings-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const data=path.join(root,'data');mkdirSync(data);
 const defs=['docs','marketing'].map((id,i)=>({id,name:id,dir:path.join(root,id),repo:'uffici/Uff_'+id,forgejoId:101+i,palette:i,addedBy:'Fixture',addedAt:123+i}));
 for(const [i,d] of defs.entries()) {
  mkdirSync(path.join(d.dir,'.agent-office'),{recursive:true});
  writeFileSync(path.join(d.dir,'.agent-office/workers.json'),JSON.stringify([{id:i?'112233445566':'aabbccddeeff',name:i?'Nova':'Pixel',deskId:'desk-1',kind:'agent',provider:'codex',model:'gpt-6.1-terra',color:'#112233',sessionId:'fixture-session',createdBy:'Fixture',createdAt:1}]));
 }
 writeFileSync(path.join(data,'floors.json'),JSON.stringify(defs));new FloorRegistry(data).read();
 const sql=<T>(fn:(db:Database.Database)=>T):T=>{const db=new Database(path.join(data,'configuration.sqlite3'));db.pragma('foreign_keys=ON');try{return fn(db);}finally{db.close();}};
 if(schema4)sql(legacyOfficeColumns);
 const children=()=>sql(db=>Object.fromEntries(['office_desks','agents','agent_settings'].map(table=>[table,db.prepare('SELECT * FROM '+table+' ORDER BY 1,2').all()])));
 return{root,data,defs,sql,children};
}

test('schema4 bindings separate without changing public definitions, children or metadata',t=>{
 const f=fixture(t,true),before=f.children(),old=f.sql(db=>db.prepare('SELECT * FROM offices ORDER BY position').all());
 assert.deepEqual(new FloorRegistry(f.data).read(),f.defs);assert.deepEqual(f.children(),before);
 f.sql(db=>{
  assert.equal(db.pragma('user_version',{simple:true}),5);assert.equal(db.pragma('foreign_keys',{simple:true}),1);
  const cols=(db.pragma('table_info(offices)') as {name:string}[]).map(r=>r.name);for(const field of ['workspace','repository','forgejo_id'])assert.equal(cols.includes(field),false);
  assert.deepEqual(db.prepare('SELECT o.*,b.workspace,b.repository,b.forgejo_id FROM offices o JOIN office_bindings b ON b.office_id=o.id ORDER BY position').all(),old);
  assert.deepEqual(db.pragma('foreign_key_check'),[]);assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
 });
 assert.equal(new AgentRegistry(f.data,'docs').load()[0].sessionId,'fixture-session');
});

test('names and layout-only changes preserve binding revisions; binding edits advance their own revision',t=>{
 const f=fixture(t),r=new FloorRegistry(f.data);r.read();r.write([{...f.defs[0],name:'Renamed'},f.defs[1]]);
 f.sql(db=>assert.deepEqual(db.prepare('SELECT revision FROM office_bindings ORDER BY office_id').all(),[{revision:1},{revision:1}]));
 r.write([{...f.defs[0],repo:'uffici/New',forgejoId:999},f.defs[1]]);
 assert.equal(new FloorRegistry(f.data).read()[0].repo,'uffici/New');f.sql(db=>assert.equal((db.prepare("SELECT revision FROM office_bindings WHERE office_id='docs'").get() as {revision:number}).revision,2));
});

test('a moved workspace is joined consistently for agents and late writes stay in the old checkout',t=>{
 const f=fixture(t),old=new AgentRegistry(f.data,'docs'),workers=old.load(),moved=path.join(f.root,'moved');cpSync(f.defs[0].dir,moved,{recursive:true});
 const r=new FloorRegistry(f.data);r.read();r.write([{...f.defs[0],dir:moved},f.defs[1]]);
 workers[0].activity='Late old checkout';old.save(workers);
 assert.equal(new AgentRegistry(f.data,'docs').load()[0].activity,undefined);assert.equal(new FloorRegistry(f.data).read()[0].dir,moved);
 assert.equal(JSON.parse(readFileSync(path.join(f.defs[0].dir,'.agent-office/workers.json'),'utf8'))[0].activity,'Late old checkout');
});

test('clearing remote references retains the workspace and unconfigured values exactly',t=>{
 const f=fixture(t),r=new FloorRegistry(f.data);r.read();const{repo,forgejoId,...bare}=f.defs[0];r.write([bare,f.defs[1]]);
 assert.deepEqual(new FloorRegistry(f.data).read()[0],bare);f.sql(db=>assert.deepEqual(db.prepare("SELECT repository,forgejo_id FROM office_bindings WHERE office_id='docs'").get(),{repository:null,forgejo_id:null}));
});

test('stale registry writers cannot overwrite newer remote or workspace bindings',t=>{
 const f=fixture(t),a=new FloorRegistry(f.data),b=new FloorRegistry(f.data);a.read();b.read();a.write([{...f.defs[0],repo:'uffici/Current'},f.defs[1]]);
 assert.throws(()=>b.write(f.defs),/cambiato/);assert.equal(new FloorRegistry(f.data).read()[0].repo,'uffici/Current');
});

test('failed binding writes roll back identities, ordering and revisions and allow retry',t=>{
 const f=fixture(t),r=new FloorRegistry(f.data);r.read();const before=f.children();
 f.sql(db=>db.exec("CREATE TRIGGER reject_binding BEFORE UPDATE ON office_bindings WHEN NEW.repository='uffici/Fail' BEGIN SELECT RAISE(ABORT,'injected binding failure'); END"));
 assert.throws(()=>r.write([f.defs[1],{...f.defs[0],name:'Must roll back',repo:'uffici/Fail'}]),/injected binding failure/);
 assert.deepEqual(new FloorRegistry(f.data).read(),f.defs);assert.deepEqual(f.children(),before);
 f.sql(db=>db.exec('DROP TRIGGER reject_binding'));r.write([{...f.defs[0],repo:'uffici/Recovered'},f.defs[1]]);assert.equal(new FloorRegistry(f.data).read()[0].repo,'uffici/Recovered');
});

test('workspace uniqueness and child FK restrict prevent cross-office corruption',t=>{
 const f=fixture(t),r=new FloorRegistry(f.data);r.read();assert.throws(()=>r.write([f.defs[0],{...f.defs[1],dir:f.defs[0].dir}]),/duplicato/);
 f.sql(db=>{assert.throws(()=>db.exec("DELETE FROM offices WHERE id='docs'"),/FOREIGN KEY/);assert.throws(()=>db.exec("INSERT INTO office_bindings VALUES('missing','/missing',NULL,NULL,1)"),/FOREIGN KEY/);});
 assert.deepEqual(new FloorRegistry(f.data).read(),f.defs);
});

test('a missing binding is reported instead of silently hiding or recreating its office',t=>{
 const f=fixture(t);f.sql(db=>db.exec("DELETE FROM office_bindings WHERE office_id='docs'"));assert.throws(()=>new FloorRegistry(f.data).read(),/incompleti/);
 f.sql(db=>assert.equal((db.prepare('SELECT count(*) n FROM offices').get() as {n:number}).n,2));
});

test('detaching explicitly removes the binding but retains checkout, latest agent settings and reusable definition',t=>{
 const f=fixture(t),r=new FloorRegistry(f.data);r.read();r.write([f.defs[1]]);assert.ok(existsSync(f.defs[0].dir));
 f.sql(db=>assert.equal((db.prepare('SELECT count(*) n FROM office_bindings').get() as {n:number}).n,1));
 r.write(f.defs);assert.deepEqual(new FloorRegistry(f.data).read(),f.defs);assert.equal(new AgentRegistry(f.data,'docs').load()[0].model,'gpt-6.1-terra');
});

test('invalid legacy bindings roll back the rebuilt parent and restore FK enforcement',t=>{
 const f=fixture(t,true),before=f.children();f.sql(db=>{db.exec("UPDATE offices SET forgejo_id=-1 WHERE id='docs'");assert.throws(()=>migrateOfficeBindings(db));assert.equal(db.pragma('foreign_keys',{simple:true}),1);assert.equal(db.pragma('user_version',{simple:true}),4);assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='office_bindings'").get(),undefined);});
 assert.deepEqual(f.children(),before);f.sql(db=>db.exec("UPDATE offices SET forgejo_id=101 WHERE id='docs'"));assert.deepEqual(new FloorRegistry(f.data).read(),f.defs);
});

test('custom SQL objects are retained and block destructive parent rebuilding',t=>{
 const f=fixture(t,true);f.sql(db=>db.exec('CREATE TRIGGER retained_trigger BEFORE UPDATE ON offices BEGIN SELECT 1; END'));
 assert.throws(()=>new FloorRegistry(f.data).read(),/personalizzati/);f.sql(db=>{assert.equal(db.pragma('user_version',{simple:true}),4);assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE name='retained_trigger'").get());db.exec('DROP TRIGGER retained_trigger');});assert.deepEqual(new FloorRegistry(f.data).read(),f.defs);
});

test('migration checksum is validated independently after cutover',t=>{
 const f=fixture(t);f.sql(db=>db.prepare('UPDATE schema_migrations SET checksum=? WHERE version=5').run('0'.repeat(64)));assert.throws(()=>new FloorRegistry(f.data).read(),/non riconosciuta/);
});

test('a process crash after rebuilding but before commit leaves schema4 and all children intact',t=>{
 const f=fixture(t,true),before=f.children();
 const script=`import Database from 'better-sqlite3';const original=Database.prototype.exec;Database.prototype.exec=function(sql){const result=original.call(this,sql);if(sql.includes('CREATE TABLE office_bindings'))process.exit(53);return result;};const{FloorRegistry}=await import('./src/server/floor-registry.ts');new FloorRegistry(process.argv[1]).read();`;
 const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script,f.data],{cwd:process.cwd(),encoding:'utf8'});assert.equal(child.status,53,child.stderr);
 f.sql(db=>{assert.equal(db.pragma('user_version',{simple:true}),4);assert.ok((db.pragma('table_info(offices)') as {name:string}[]).some(c=>c.name==='workspace'));});assert.deepEqual(f.children(),before);assert.deepEqual(new FloorRegistry(f.data).read(),f.defs);
});
