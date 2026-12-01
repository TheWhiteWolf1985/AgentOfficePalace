import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgentRegistry } from '../src/server/agent-registry.js';
import { FloorRegistry } from '../src/server/floor-registry.js';
import { legacyContainerColumns } from './helpers/configuration-schema.js';
import { Ledger } from '../src/server/usage.js';
import { WorkerManager } from '../src/server/workers/manager.js';
import { DockerWorkers } from '../src/server/workers/docker-lifecycle.js';
import { setWorkerPaused,unpauseWorker } from '../src/server/workers/persist.js';
import type { Worker,WorkerContext } from '../src/server/workers/types.js';

function fixture(t:{after(fn:()=>void):void},schema5=false) {
 const root=mkdtempSync(path.join(tmpdir(),'aop-containers-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
 const data=path.join(root,'data');mkdirSync(data);
 const defs=['docs','marketing'].map(id=>({id,name:id,dir:path.join(root,id),palette:0,addedBy:'Fixture',addedAt:1}));
 const file=(i=0)=>path.join(defs[i].dir,'.agent-office/workers.json');
 for(let i=0;i<2;i++) {
  mkdirSync(path.dirname(file(i)),{recursive:true});writeFileSync(file(i),JSON.stringify([
   {id:i?'112233445566':'aabbccddeeff',kind:'agent',name:i?'Nova':'Pixel',deskId:'desk-1',provider:'codex',runtime:'docker',paused:true,sharedCodexLogin:true,color:'#112233',model:'gpt-6.1-terra',sessionId:'fixture-session',hookToken:'fixture-private',createdBy:'Fixture',createdAt:1,containerEngine:{model:'running-model',effort:'low'}},
   {id:i?'223344556677':'bbccddeeff00',kind:'shell',name:i?'Console2':'Console',deskId:'desk-2',color:'#abcdef',createdBy:'Fixture',createdAt:2}
  ]));
 }
 writeFileSync(path.join(data,'floors.json'),JSON.stringify(defs));new FloorRegistry(data).read();
 const sql=<T>(fn:(db:Database.Database)=>T):T=>{const db=new Database(path.join(data,'configuration.sqlite3'));db.pragma('foreign_keys=ON');try{return fn(db);}finally{db.close();}};
 if(schema5)sql(legacyContainerColumns);
 return{root,data,defs,file,sql,store:(i=0)=>new AgentRegistry(data,defs[i].id)};
}

test('schema5 census stores logical recipes for Docker and host without migrating observed state or secrets',t=>{
 const f=fixture(t,true),before=readFileSync(f.file()),identities=f.sql(db=>db.prepare('SELECT * FROM agents ORDER BY id').all()),settings=f.sql(db=>db.prepare('SELECT * FROM agent_settings ORDER BY agent_id').all());
 const workers=f.store().load();assert.equal(workers[0].runtime,'docker');assert.equal(workers[0].paused,true);assert.equal(workers[0].sharedCodexLogin,true);assert.equal(workers[1].runtime,undefined);
 assert.deepEqual(readFileSync(f.file()),before);assert.deepEqual(f.sql(db=>db.prepare('SELECT * FROM agents ORDER BY id').all()),identities);assert.deepEqual(f.sql(db=>db.prepare('SELECT * FROM agent_settings ORDER BY agent_id').all()),settings);
 f.sql(db=>{assert.equal(db.pragma('user_version',{simple:true}),7);assert.deepEqual(db.prepare('SELECT runtime,count(*) n FROM agent_containers GROUP BY runtime ORDER BY runtime').all(),[{runtime:'docker',n:2},{runtime:'host',n:2}]);assert.deepEqual(db.pragma('foreign_key_check'),[]);const bytes=db.serialize();for(const secret of ['fixture-private','fixture-session','running-model'])assert.equal(bytes.includes(Buffer.from(secret)),false,secret);});
});

test('SQL owns requested pause and shared-login choices; stale JSON cannot change execution mode',t=>{
 const f=fixture(t),s=f.store(),rows=s.load();rows[0].paused=false;delete rows[0].sharedCodexLogin;s.save(rows);
 const json=JSON.parse(readFileSync(f.file(),'utf8'));for(const key of ['runtime','paused','sharedCodexLogin'])assert.equal(key in json[0],false,key);
 assert.equal(json[0].containerEngine.model,'running-model');assert.equal(json[0].sessionId,'fixture-session');
 Object.assign(json[0],{runtime:'host',paused:true,sharedCodexLogin:true});writeFileSync(f.file(),JSON.stringify(json));
 const restored=f.store().load();assert.equal(restored[0].runtime,'docker');assert.equal(restored[0].paused,false);assert.equal(restored[0].sharedCodexLogin,undefined);assert.equal(restored[1].runtime,undefined);
});

test('observed engine, activity and terminal updates do not advance runtime configuration revisions',t=>{
 const f=fixture(t),s=f.store(),rows=s.load(),before=f.sql(db=>db.prepare('SELECT * FROM agent_containers ORDER BY agent_id').all());rows[0].containerEngine={model:'observed-new-model',effort:'high'};rows[0].activity='Observed activity';s.save(rows);
 assert.deepEqual(f.sql(db=>db.prepare('SELECT * FROM agent_containers ORDER BY agent_id').all()),before);assert.equal((f.store().load()[0].containerEngine as {model:string}).model,'observed-new-model');
});

test('stale same-office configuration conflicts while another office remains independent',t=>{
 const f=fixture(t),a=f.store(),b=f.store(),c=f.store(1),ar=a.load(),br=b.load(),cr=c.load();ar[0].paused=false;a.save(ar);br[0].sharedCodexLogin=undefined;assert.throws(()=>b.save(br),/cambiata/);cr[0].paused=false;c.save(cr);assert.equal(f.store().load()[0].sharedCodexLogin,true);assert.equal(f.store(1).load()[0].paused,false);
});

test('runtime-only SQL changes participate in the cross-store journal and roll back on failure',t=>{
 const f=fixture(t),s=f.store(),rows=s.load(),before=readFileSync(f.file());rows[0].paused=false;rows[0].sessionId='must-roll-back';
 f.sql(db=>db.exec("CREATE TRIGGER reject_runtime_commit BEFORE UPDATE OF agents_revision ON offices BEGIN SELECT RAISE(ABORT,'runtime commit failed'); END"));
 assert.throws(()=>s.save(rows),/runtime commit failed/);assert.deepEqual(readFileSync(f.file()),before);assert.equal(f.store().load()[0].paused,true);
 f.sql(db=>db.exec('DROP TRIGGER reject_runtime_commit'));s.save(rows);assert.equal(f.store().load()[0].paused,false);
});

test('invalid recipes and flags preserve both stores and do not invent Docker configuration for host workers',t=>{
 const f=fixture(t),s=f.store(),rows=s.load(),before=readFileSync(f.file());
 for(const change of [{runtime:'unknown'},{provider:'claude'},{kind:'shell'},{paused:'yes'},{sharedCodexLogin:'yes'}])assert.throws(()=>s.save([{...rows[0],...change},rows[1]]),/non valid/);
 assert.throws(()=>s.save([rows[0],{...rows[1],sharedCodexLogin:true}]),/senza runtime/);assert.deepEqual(readFileSync(f.file()),before);
 f.sql(db=>assert.throws(()=>db.exec("UPDATE agent_containers SET template_ref=NULL WHERE runtime='docker'"),/CHECK/));
});

test('missing profiles fail closed and parent deletion is restricted; unrelated floor writes do not recreate defaults',t=>{
 const f=fixture(t);f.sql(db=>{assert.throws(()=>db.exec("DELETE FROM agents WHERE id='aabbccddeeff'"),/FOREIGN KEY/);db.exec("DELETE FROM agent_containers WHERE agent_id='aabbccddeeff'");});
 assert.throws(()=>f.store().load(),/incompleti/);const r=new FloorRegistry(f.data);r.read();r.write(f.defs);assert.throws(()=>f.store().load(),/incompleti/);
});

test('detaching and reattaching preserves runtime recipe and requested pause with no container operation',t=>{
 const f=fixture(t),s=f.store(),rows=s.load();rows[0].paused=false;s.save(rows);const r=new FloorRegistry(f.data);r.read();r.write([f.defs[1]]);
 const detached=JSON.parse(readFileSync(f.file(),'utf8'));assert.equal(detached[0].runtime,'docker');assert.equal(detached[0].paused,false);
 f.sql(db=>assert.equal((db.prepare('SELECT count(*) n FROM agent_containers').get() as {n:number}).n,2));r.write(f.defs);assert.equal(f.store().load()[0].paused,false);assert.equal(f.store().load()[0].sharedCodexLogin,true);
});

test('malformed legacy runtime aborts only migration6 and retains its exact source',t=>{
 const f=fixture(t,true),rows=JSON.parse(readFileSync(f.file(),'utf8'));rows[0].runtime='unknown';const raw=JSON.stringify(rows);writeFileSync(f.file(),raw);assert.throws(()=>f.store().load(),/non valido/);assert.equal(readFileSync(f.file(),'utf8'),raw);f.sql(db=>assert.equal(db.pragma('user_version',{simple:true}),5));
});

test('runtime migration checksum is checked independently',t=>{
 const f=fixture(t);f.sql(db=>db.prepare('UPDATE schema_migrations SET checksum=? WHERE version=6').run('0'.repeat(64)));assert.throws(()=>f.store().load(),/non riconosciuta/);
});

test('failed pause/start persistence restores memory and never leaves a provisioning flag',async()=>{
 const w={info:{id:'aabbccddeeff',kind:'agent',provider:'codex',runtime:'docker',paused:true}} as Worker;
 const ctx={workers:new Map([[w.info.id,w]]),persist(){throw Error('disk failed');}} as unknown as WorkerContext;
 assert.throws(()=>setWorkerPaused(ctx,w,false),/disk failed/);assert.equal(w.info.paused,true);assert.equal(unpauseWorker(ctx,w),'disk failed');
 const docker=new DockerWorkers(ctx);assert.throws(()=>docker.launch(w,undefined,undefined,()=>assert.fail('attached without persistence'),()=>assert.fail('unexpected callback')),/disk failed/);assert.equal(docker.busy(w.info.id),false);
 await assert.rejects(docker.pause(w.info.id),/disk failed/);assert.equal(w.info.paused,true);assert.equal(docker.busy(w.info.id),false);
});

test('registered manager refuses resume before touching a container when the requested pause cannot be saved',t=>{
 const f=fixture(t),book=new Ledger(path.dirname(f.file()),{pauseHiring:false},()=>{},()=>{}),manager=new WorkerManager(f.defs[0].dir,path.dirname(f.file()),process.execPath,[],{url:'http://127.0.0.1:1',token:''},{update(){},remove(){},data(){},screen(){},toast(){}},book,undefined,undefined,undefined,undefined,undefined,f.store());
 try {
  (manager as unknown as {launch():void}).launch=()=>assert.fail('started before the durable choice');
  f.sql(db=>db.exec("CREATE TRIGGER reject_unpause BEFORE UPDATE OF paused ON agent_containers WHEN NEW.paused=0 BEGIN SELECT RAISE(ABORT,'pause save failed'); END"));
  assert.match(manager.resume('aabbccddeeff')??'',/pause save failed/);assert.equal(manager.get('aabbccddeeff')?.paused,true);assert.equal(f.store().load()[0].paused,true);
 }finally{manager.shutdown(true);}
});
