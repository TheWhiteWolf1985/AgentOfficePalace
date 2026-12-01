import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CONFIGURATION_DATABASE, FloorRegistry, type FloorDef } from '../src/server/floor-registry.js';

function fixture(t: { after(fn: () => void): void }, withLegacy = true) {
  const data = mkdtempSync(path.join(tmpdir(),'aop-registry-'));
  t.after(() => rmSync(data,{recursive:true,force:true}));
  const defs: FloorDef[] = ['documenti','marketing'].map((id,i) => ({id,name:id,dir:path.join(data,id),repo:'uffici/Uff_'+id,
    forgejoId:101+i,palette:i,addedBy:'Juri',addedAt:1700000000000+i}));
  const file = path.join(data,'floors.json'), database = path.join(data,CONFIGURATION_DATABASE);
  const bytes = Buffer.from(JSON.stringify(defs,null,2));
  if (withLegacy) writeFileSync(file,bytes);
  const sql = <T>(work: (db: Database.Database) => T): T => { const db = new Database(database); try { return work(db); } finally { db.close(); } };
  return {data,defs,file,database,bytes,sql};
}

test('legacy offices migrate with order, identities, bindings and an exact private recovery copy', t => {
  const f = fixture(t), registry = new FloorRegistry(f.data);
  assert.deepEqual(registry.read(),f.defs);
  assert.equal(existsSync(f.file),false);
  const folder = path.join(f.data,'configuration-backups','offices-v0-'+createHash('sha256').update(f.bytes).digest('hex').slice(0,24));
  assert.deepEqual(readFileSync(path.join(folder,'floors.json')),f.bytes);
  const before = new Database(path.join(folder,'configuration-before.sqlite3'),{readonly:true,fileMustExist:true});
  try { assert.equal(before.pragma('integrity_check',{simple:true}),'ok');assert.equal(before.pragma('user_version',{simple:true}),0); }
  finally { before.close(); }
  if (process.platform !== 'win32') assert.equal(statSync(f.database).mode & 0o777,0o600);
  f.sql(db => {
    assert.equal(db.pragma('user_version',{simple:true}),7);
    assert.equal(db.pragma('journal_mode',{simple:true}),'wal');
    assert.equal(db.pragma('integrity_check',{simple:true}),'ok');
    assert.deepEqual(db.prepare('SELECT id,position FROM offices ORDER BY position').all(),[{id:'documenti',position:0},{id:'marketing',position:1}]);
    assert.deepEqual(db.prepare('SELECT version,name FROM schema_migrations ORDER BY version').all(),[{version:1,name:'offices'},{version:2,name:'office_desks'},{version:3,name:'agents'},{version:4,name:'agent_settings'},{version:5,name:'office_bindings'},{version:6,name:'agent_containers'},{version:7,name:'agent_forgejo_bindings'}]);
  });
  assert.deepEqual(new FloorRegistry(f.data).read(),f.defs);
});

test('a clean installation creates only the ledger and empty office registry', t => {
  const f=fixture(t,false);
  assert.deepEqual(new FloorRegistry(f.data).read(),[]);
  assert.equal(existsSync(f.file),false);
  assert.equal(existsSync(path.join(f.data,'configuration-backups')),false);
  f.sql(db => assert.deepEqual(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all(),[{name:'agent_containers'},{name:'agent_forgejo_bindings'},{name:'agent_settings'},{name:'agents'},{name:'office_bindings'},{name:'office_desks'},{name:'offices'},{name:'schema_migrations'}]));
});

test('the already prepared schema-zero database is adopted without another business table', t => {
  const f=fixture(t);
  f.sql(db => db.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL UNIQUE,checksum TEXT NOT NULL,applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP) STRICT"));
  assert.deepEqual(new FloorRegistry(f.data).read(),f.defs);
});

test('save, reorder and deletion persist without writing a live floors.json or resurrecting removed offices', t => {
  const f=fixture(t), r=new FloorRegistry(f.data);r.read();
  const changed=[{...f.defs[1],name:'Marketing aggiornato'},f.defs[0]];
  r.write(changed);
  assert.deepEqual(new FloorRegistry(f.data).read(),changed);
  r.write([]);
  // Simulate a crash after the migration committed, before its old JSON was retired.
  writeFileSync(f.file,f.bytes);
  assert.deepEqual(new FloorRegistry(f.data).read(),[]);
  assert.equal(existsSync(f.file),false);
});

test('concurrent registry writers reject stale snapshots before changing rows', t => {
  const f=fixture(t), first=new FloorRegistry(f.data), second=new FloorRegistry(f.data);
  first.read();second.read();
  const changed=[{...f.defs[0],name:'Primo'},f.defs[1]];first.write(changed);
  assert.throws(() => second.write([{...f.defs[0],name:'Secondo'},f.defs[1]]),/cambiato/);
  assert.deepEqual(new FloorRegistry(f.data).read(),changed);
  second.read();second.write(changed);
});

test('a SQL failure rolls back rows, positions and revisions, and leaves the writer reusable', t => {
  const f=fixture(t), r=new FloorRegistry(f.data);r.read();
  f.sql(db => db.exec("CREATE TRIGGER reject_name BEFORE INSERT ON offices WHEN NEW.name='Fail' BEGIN SELECT RAISE(ABORT,'injected failure'); END"));
  assert.throws(() => r.write([{...f.defs[0],name:'Fail'},f.defs[1]]),/injected failure/);
  assert.deepEqual(new FloorRegistry(f.data).read(),f.defs);
  f.sql(db => { assert.deepEqual(db.prepare('SELECT position,revision FROM offices ORDER BY position').all(),[{position:0,revision:1},{position:1,revision:1}]);db.exec('DROP TRIGGER reject_name'); });
  r.write([{...f.defs[0],name:'Recovered'},f.defs[1]]);
  assert.equal(new FloorRegistry(f.data).read()[0].name,'Recovered');
});

test('invalid legacy JSON and duplicate identities or workspaces are retained instead of starting empty', t => {
  const root=mkdtempSync(path.join(tmpdir(),'aop-bad-registry-'));t.after(() => rmSync(root,{recursive:true,force:true}));
  const cases=['{broken','{}',JSON.stringify([{id:'x',dir:'relative'}]),JSON.stringify([{id:'x',dir:root},{id:'x',dir:path.join(root,'other')}]),
    JSON.stringify([{id:'a',dir:root},{id:'b',dir:root}])];
  for (const [i,bytes] of cases.entries()) {
    const dir=path.join(root,String(i));mkdirSync(dir);const file=path.join(dir,'floors.json');writeFileSync(file,bytes);
    assert.throws(() => new FloorRegistry(dir).read());
    assert.equal(readFileSync(file,'utf8'),bytes);
    const db=new Database(path.join(dir,CONFIGURATION_DATABASE));
    try { assert.equal(db.pragma('user_version',{simple:true}),0);assert.equal((db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name='offices'").get() as {n:number}).n,0); } finally { db.close(); }
  }
});

test('unexpected JSON after cutover cannot overwrite the database', t => {
  const f=fixture(t);new FloorRegistry(f.data).read();
  const text=JSON.stringify([{...f.defs[0],name:'Unexpected'}]);writeFileSync(f.file,text);
  assert.throws(() => new FloorRegistry(f.data).read(),/JSON inatteso/);
  assert.equal(readFileSync(f.file,'utf8'),text);
  f.sql(db => assert.equal((db.prepare('SELECT name FROM offices WHERE id=?').get(f.defs[0].id) as {name:string}).name,f.defs[0].name));
});

test('a future schema or changed migration checksum is rejected without falling back to JSON', t => {
  const f=fixture(t);new FloorRegistry(f.data).read();
  f.sql(db => db.pragma('user_version = 8'));
  assert.throws(() => new FloorRegistry(f.data).read(),/piu recente/);
  assert.equal(existsSync(f.file),false);
  f.sql(db => {db.pragma('user_version = 7');db.prepare('UPDATE schema_migrations SET checksum=?').run('0'.repeat(64));});
  assert.throws(() => new FloorRegistry(f.data).read(),/non riconosciuta/);
});

test('invalid changes leave the authoritative registry and recovery copies intact', t => {
  const f=fixture(t), r=new FloorRegistry(f.data);r.read();
  const before=readdirSync(path.join(f.data,'configuration-backups'));
  assert.throws(() => r.write([f.defs[0],f.defs[0]]),/duplicato/);
  assert.throws(() => r.write([{...f.defs[0],dir:'relative'}]),/Workspace/);
  assert.deepEqual(new FloorRegistry(f.data).read(),f.defs);
  assert.deepEqual(readdirSync(path.join(f.data,'configuration-backups')),before);
});

test('a linked database is never opened or changed', {skip:process.platform==='win32'}, t => {
  const f=fixture(t,false), other=path.join(f.data,'other.sqlite3');writeFileSync(other,'untouched');symlinkSync(other,f.database);
  assert.throws(() => new FloorRegistry(f.data).read(),/non valido/);
  assert.equal(readFileSync(other,'utf8'),'untouched');
});
