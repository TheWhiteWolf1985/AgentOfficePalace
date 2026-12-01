import { legacyOfficeColumns } from './helpers/configuration-schema.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FloorRegistry, OfficePlanRegistry } from '../src/server/floor-registry.js';
import { FloorPlanStore } from '../src/server/floorplan.js';
import { DESK_BY_ID, WING_DESKS } from '../src/shared/layout.js';
import { SIGN_COLORS } from '../src/shared/floorplan.js';

function fixture(t: {after(fn: () => void): void}) {
  const root=mkdtempSync(path.join(tmpdir(),'aop-desks-'));t.after(() => rmSync(root,{recursive:true,force:true}));
  const defs=['docs','marketing'].map((id,i) => ({id,name:id,dir:path.join(root,id),palette:i,addedBy:'Test',addedAt:i}));
  for (const d of defs) mkdirSync(path.join(d.dir,'.agent-office'),{recursive:true});
  const registry=new FloorRegistry(root);registry.read();registry.write(defs);
  const sql=<T>(fn: (db: Database.Database) => T): T => {const db=new Database(path.join(root,'configuration.sqlite3'));db.pragma('foreign_keys=ON');try{return fn(db);}finally{db.close();}};
  const file=(id=0) => path.join(defs[id].dir,'.agent-office','floorplan.json');
  const schema1=() => sql(db => {legacyOfficeColumns(db);db.exec('DROP TABLE agent_settings; DELETE FROM schema_migrations WHERE version=4; DROP TABLE agents; ALTER TABLE offices DROP COLUMN agents_revision; DELETE FROM schema_migrations WHERE version=3; DROP TABLE office_desks; ALTER TABLE offices DROP COLUMN plan_revision; ALTER TABLE offices DROP COLUMN wing; DELETE FROM schema_migrations WHERE version=2; PRAGMA user_version=1;');});
  const store=(id=0) => new FloorPlanStore(root,defs[id].id);
  return {root,defs,registry,sql,file,schema1,store};
}
const label={text:'Documenti',color:SIGN_COLORS[2].color,by:'Juri',at:123456};

test('schema1 migrates all floor layouts with labels, reserved seats and exact recovery copies',t => {
  const f=fixture(t);f.schema1();
  const plan={wing:1,labels:{'desk-2':label,[WING_DESKS.at(-1)!.id]:{...label,text:'Future'}}};
  const bytes=Buffer.from(JSON.stringify(plan));writeFileSync(f.file(),bytes);
  new FloorRegistry(f.root).read();
  assert.deepEqual(f.store().state(),plan);
  assert.deepEqual(f.store(1).state(),{wing:0,labels:{}});
  assert.equal(existsSync(f.file()),false);
  const copy=path.join(f.root,'configuration-backups','office-desks','docs',createHash('sha256').update(bytes).digest('hex').slice(0,24),'floorplan.json');
  assert.deepEqual(readFileSync(copy),bytes);
  f.sql(db => {
    assert.equal(db.pragma('user_version',{simple:true}),7);
    assert.equal((db.prepare('SELECT count(*) n FROM office_desks').get() as {n:number}).n,DESK_BY_ID.size*2);
    assert.deepEqual(db.prepare("SELECT built FROM office_desks WHERE office_id='docs' AND desk_id='chief-desk'").get(),{built:1});
    assert.deepEqual(db.prepare('SELECT built FROM office_desks WHERE office_id=? AND desk_id=?').get('docs',WING_DESKS.at(-1)!.id),{built:0});
    assert.deepEqual(db.pragma('foreign_key_check'),[]);
  });
});

test('a malformed legacy plan aborts schema2 without losing schema1 or the original file',t => {
  const f=fixture(t);f.schema1();writeFileSync(f.file(),'{broken');
  assert.throws(() => new FloorRegistry(f.root).read());
  assert.equal(readFileSync(f.file(),'utf8'),'{broken');
  f.sql(db => {assert.equal(db.pragma('user_version',{simple:true}),1);assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='office_desks'").get(),undefined);});
});

test('an invalid schema1 identity cannot redirect layout recovery paths',t => {
  const f=fixture(t);f.schema1();
  f.sql(db => db.prepare("UPDATE offices SET id='../escape' WHERE id='docs'").run());
  assert.throws(() => new FloorRegistry(f.root).read(),/Identita o workspace/);
  f.sql(db => assert.equal(db.pragma('user_version',{simple:true}),1));
  assert.equal(existsSync(path.join(f.root,'configuration-backups','escape')),false);
});

test('stale same-office writers are rejected and another office can save independently',t => {
  const f=fixture(t),a=f.store(),b=f.store(),other=f.store(1);
  assert.equal(typeof a.label('desk-1','First',undefined,'Juri'),'object');
  assert.match(b.label('desk-2','Stale',undefined,'Bo') as string,/cambiata/);
  assert.deepEqual(b.state(),{wing:0,labels:{}});
  assert.equal(typeof other.label('desk-2','Marketing',undefined,'Bo'),'object');
  assert.deepEqual(Object.keys(f.store().state().labels),['desk-1']);
  assert.deepEqual(Object.keys(f.store(1).state().labels),['desk-2']);
});

test('office names and workspace moves do not reset plans or conflict with plan revisions',t => {
  const f=fixture(t),r=new FloorRegistry(f.root);r.read();
  const p=f.store();p.label('desk-4','Persistent',undefined,'Juri');p.expand();
  const dir=path.join(f.root,'moved');mkdirSync(path.join(dir,'.agent-office'),{recursive:true});
  r.write([{...f.defs[0],dir,name:'Moved'},f.defs[1]]);
  assert.deepEqual(f.store().state(),p.state());
  assert.equal(existsSync(path.join(dir,'.agent-office','floorplan.json')),false);
});

test('a SQL failure rolls back labels, wing, built flags and in-memory state together',t => {
  const f=fixture(t),plan=f.store();
  f.sql(db => db.exec("CREATE TRIGGER fail_plan BEFORE UPDATE ON offices WHEN NEW.wing=1 BEGIN SELECT RAISE(ABORT,'injected plan failure'); END"));
  assert.match(plan.expand() as string,/injected plan failure/);
  assert.equal(plan.wing,0);
  assert.equal(f.store().wing,0);
  f.sql(db => {assert.deepEqual(db.prepare('SELECT built FROM office_desks WHERE office_id=? AND desk_id=?').get('docs',WING_DESKS[0].id),{built:0});db.exec('DROP TRIGGER fail_plan');});
  assert.ok(Array.isArray(plan.expand()));
  assert.equal(plan.wing,1);
});

test('shrinking preserves future labels and removing a floor retains its reusable checkout plan',t => {
  const f=fixture(t),plan=f.store();plan.expand();plan.label(WING_DESKS[0].id,'Keep',undefined,'Juri');plan.shrink(() => false);
  const expected=plan.state(),r=new FloorRegistry(f.root);r.read();r.write([f.defs[1]]);
  assert.deepEqual(JSON.parse(readFileSync(f.file(),'utf8')),expected);
  f.sql(db => assert.equal((db.prepare("SELECT count(*) n FROM office_desks WHERE office_id='docs'").get() as {n:number}).n,0));
  r.write([{...f.defs[0],id:'recreated'},f.defs[1]]);
  assert.deepEqual(new FloorPlanStore(f.root,'recreated').state(),expected);
  assert.equal(existsSync(f.file()),false);
});

test('unexpected or dangling desk records cannot be used or assigned to another office',t => {
  const f=fixture(t);
  f.sql(db => assert.throws(() => db.prepare('INSERT INTO office_desks(office_id,desk_id,built) VALUES(?,?,?)').run('missing','desk-1',1),/FOREIGN KEY/));
  f.sql(db => db.prepare('DELETE FROM office_desks WHERE office_id=? AND desk_id=?').run('docs','desk-1'));
  assert.throws(() => f.store(),/Censimento/);
  assert.equal(f.store(1).wing,0);
});

test('an unrecognized source after cutover never replaces the central layout',t => {
  const f=fixture(t);f.store().label('desk-1','Keep',undefined,'Juri');
  writeFileSync(f.file(),'{}');assert.throws(() => f.store(),/JSON inatteso/);
  assert.equal(readFileSync(f.file(),'utf8'),'{}');
  f.sql(db => assert.deepEqual(db.prepare("SELECT label_text FROM office_desks WHERE office_id='docs' AND desk_id='desk-1'").get(),{label_text:'Keep'}));
});

test('unknown plans and invalid SQL-bound input cannot create orphan rows',t => {
  const f=fixture(t);assert.throws(() => new OfficePlanRegistry(f.root,'missing').read(),/non inizializzata/);
  const r=new OfficePlanRegistry(f.root,'docs');r.read();
  assert.throws(() => r.write({wing:99,labels:{}}),/non valida/);
  assert.equal(f.store().wing,0);
});

test('a symlink legacy plan is rejected before migration', {skip:process.platform==='win32'?'Windows requires symlink privilege; exercised on Debian':false},t => {
  const f=fixture(t);f.schema1();const target=path.join(f.root,'outside.json');writeFileSync(target,'{}');symlinkSync(target,f.file());
  assert.throws(() => new FloorRegistry(f.root).read(),/JSON non valida/);
  assert.equal(readFileSync(target,'utf8'),'{}');
});
