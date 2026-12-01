import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import { existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FloorRegistry } from '../src/server/floor-registry.js';
import { AgentRegistry } from '../src/server/agent-registry.js';
import { exportForgeBindings,forgeIdentityFile,readForgeIdentity,writeForgeIdentity } from '../src/server/agent-forgejo-bindings.js';
import { assignForge,floorIdentities,forgeView,workerForge } from '../src/server/forgejo-agents.js';
import { repositoryOperation } from '../src/server/worker-repository.js';
import { legacyForgeBindings } from './helpers/configuration-schema.js';

function fixture(t:{after(fn:()=>void):void},migrate=true) {
 const root=mkdtempSync(path.join(tmpdir(),'aop-forge-sql-')),data=path.join(root,'data'),runtime=path.join(root,'runtime');mkdirSync(data);mkdirSync(path.join(runtime,'forgejo-identities'),{recursive:true});
 const before=process.env.AGENT_OFFICE_CODEX_RUNTIME,cfg=process.env.AGENT_OFFICE_FLOOR_FORGEJO;
 process.env.AGENT_OFFICE_CODEX_RUNTIME=runtime;process.env.AGENT_OFFICE_FLOOR_FORGEJO=path.join(root,'forge.json');writeFileSync(process.env.AGENT_OFFICE_FLOOR_FORGEJO,JSON.stringify({url:'http://127.0.0.1:1234',organization:'offices',token:'reader-fixture'}));
 t.after(()=>{if(before===undefined)delete process.env.AGENT_OFFICE_CODEX_RUNTIME;else process.env.AGENT_OFFICE_CODEX_RUNTIME=before;if(cfg===undefined)delete process.env.AGENT_OFFICE_FLOOR_FORGEJO;else process.env.AGENT_OFFICE_FLOOR_FORGEJO=cfg;rmSync(root,{recursive:true,force:true});});
 const ids=['aabbccddeeff','ccddeeff0011'],defs=['docs','marketing'].map((id,i)=>({id,name:id,dir:path.join(root,id),repo:'offices/'+id,forgejoId:101+i,palette:0,addedBy:'Fixture',addedAt:1}));
 for(let i=0;i<2;i++){const folder=path.join(defs[i].dir,'.agent-office');mkdirSync(folder,{recursive:true});writeFileSync(path.join(folder,'workers.json'),JSON.stringify([{id:ids[i],name:i?'Nova':'Pixel',kind:'agent',deskId:'desk-1',provider:'codex',runtime:'docker',paused:true,assignment:{role:'operator',tenure:'permanent'},createdBy:'Fixture',createdAt:1}]));}
 writeFileSync(path.join(data,'floors.json'),JSON.stringify(defs));new FloorRegistry(data).read();
 const sql=<T>(fn:(db:Database.Database)=>T)=>{const db=new Database(path.join(data,'configuration.sqlite3'));db.pragma('foreign_keys=ON');try{return fn(db);}finally{db.close();}};
 sql(legacyForgeBindings);
 for(let i=0;i<2;i++)writeFileSync(forgeIdentityFile(ids[i]),JSON.stringify({id:ids[i],floor:defs[i].id,issuer:'http://127.0.0.1:1234',login:'aop-'+ids[i],userId:11+i,teamId:21+i,tokenId:31+i,repository:defs[i].repo,repositoryId:defs[i].forgejoId,role:'operator',tenure:'permanent',status:'ready',password:'password-private-fixture-'+i,secret:'token-private-fixture-'+i,extraPrivate:'keep'}));
 if(migrate)new FloorRegistry(data).read();
 return{root,data,runtime,ids,defs,sql,read:(i=0)=>readForgeIdentity(ids[i],data)!,file:(i=0)=>forgeIdentityFile(ids[i]),store:(i=0)=>new AgentRegistry(data,defs[i].id)};
}

test('schema6 census stores only metadata, preserves exact private files and leaves previous tables unchanged',t=>{
 const f=fixture(t,false),before=readFileSync(f.file()),tables=['offices','office_bindings','office_desks','agents','agent_settings','agent_containers'];
 const previous=f.sql(db=>tables.map(name=>db.prepare('SELECT * FROM '+name).all()));new FloorRegistry(f.data).read();
 assert.deepEqual(readFileSync(f.file()),before);assert.deepEqual(f.sql(db=>tables.map(name=>db.prepare('SELECT * FROM '+name).all())),previous);assert.equal(f.read().login,'aop-'+f.ids[0]);
 f.sql(db=>{assert.equal(db.pragma('user_version',{simple:true}),7);assert.equal((db.prepare('SELECT count(*) n FROM agent_forgejo_bindings').get() as {n:number}).n,2);assert.deepEqual(db.pragma('foreign_key_check'),[]);for(const privateValue of ['password-private-fixture','token-private-fixture','extraPrivate'])assert.equal(db.serialize().includes(Buffer.from(privateValue)),false);});
});

test('SQL overrides stale identity metadata; normal writes keep only private credentials in their file',t=>{
 const f=fixture(t),stale=JSON.parse(readFileSync(f.file(),'utf8'));Object.assign(stale,{login:'wrong',floor:'other',role:'chief',repository:'offices/other'});writeFileSync(f.file(),JSON.stringify(stale));
 const row=f.read();assert.equal(row.role,'operator');assert.equal(row.floor,'docs');assert.equal(row.repository,'offices/docs');row.error='Checked';writeForgeIdentity(row,f.data);
 const secret=JSON.parse(readFileSync(f.file(),'utf8'));assert.deepEqual(Object.keys(secret).sort(),['extraPrivate','id','password','secret']);assert.equal(secret.extraPrivate,'keep');assert.equal(forgeView(row.id,f.data)?.username,'aop-'+row.id);
});

test('stale binding writers conflict without changing desired agent or other-office configuration',t=>{
 const f=fixture(t),a=f.read(),b=f.read(),other=f.read(1),before=f.sql(db=>db.prepare('SELECT * FROM agents ORDER BY id').all());a.error='latest';writeForgeIdentity(a,f.data);b.error='stale';assert.throws(()=>writeForgeIdentity(b,f.data),/cambiato/);other.error='independent';writeForgeIdentity(other,f.data);
 assert.equal(f.read().error,'latest');assert.equal(f.read(1).error,'independent');assert.deepEqual(f.sql(db=>db.prepare('SELECT * FROM agents ORDER BY id').all()),before);
});

test('missing SQL bindings or credentials fail closed, and unrelated floor saves do not heal defaults',t=>{
 const f=fixture(t);f.sql(db=>db.prepare('DELETE FROM agent_forgejo_bindings WHERE agent_id=?').run(f.ids[0]));assert.throws(()=>f.read(),/non censito/);assert.throws(()=>floorIdentities('docs',f.data),/non censito/);const r=new FloorRegistry(f.data);r.read();r.write(f.defs);assert.throws(()=>f.read(),/non censito/);
 rmSync(f.file(1));assert.throws(()=>f.read(1),/non disponibile/);assert.throws(()=>floorIdentities('marketing',f.data),/non disponibile/);
});

test('cross-floor identities and invalid opaque references cannot read credentials or change membership',t=>{
 const f=fixture(t),row=f.read();row.floor='marketing';assert.throws(()=>writeForgeIdentity(row,f.data),/altro piano/);assert.throws(()=>workerForge(row.id,{id:'marketing',repo:'offices/marketing',forgejoId:102},f.data),/non disponibile/);
 f.sql(db=>{assert.throws(()=>db.exec("DELETE FROM agents WHERE id='aabbccddeeff'"),/FOREIGN KEY/);assert.throws(()=>db.exec("UPDATE agent_forgejo_bindings SET credential_ref='../other.json' WHERE agent_id='aabbccddeeff'"),/CHECK/);});assert.throws(()=>readForgeIdentity('../outside',f.data),/non valido/);
});

test('invalid legacy metadata aborts only migration7 and keeps schema6 and source bytes',t=>{
 const f=fixture(t,false),row=JSON.parse(readFileSync(f.file(),'utf8'));row.floor='other';const before=JSON.stringify(row);writeFileSync(f.file(),before);assert.throws(()=>new FloorRegistry(f.data).read(),/altro piano/);assert.equal(readFileSync(f.file(),'utf8'),before);f.sql(db=>assert.equal(db.pragma('user_version',{simple:true}),6));
});

test('a failed SQL commit after secret replacement restores both the prior token and metadata',t=>{
 const f=fixture(t),before=readFileSync(f.file()),row=f.read();row.secret='replacement-private';row.error='must rollback';
 f.sql(db=>db.exec("CREATE TABLE deferred_guard(id TEXT REFERENCES agents(id) DEFERRABLE INITIALLY DEFERRED);CREATE TRIGGER reject_binding AFTER UPDATE ON agent_forgejo_bindings BEGIN INSERT INTO deferred_guard VALUES('absent');END"));
 assert.throws(()=>writeForgeIdentity(row,f.data),/FOREIGN KEY/);assert.deepEqual(readFileSync(f.file()),before);assert.equal(f.read().error,undefined);assert.equal(existsSync(f.file().replace('.json','.pending.json')),false);
 f.sql(db=>db.exec('DROP TRIGGER reject_binding;DROP TABLE deferred_guard'));writeForgeIdentity(row,f.data);assert.equal(f.read().secret,'replacement-private');
});

for(const committed of [false,true])test('process crash '+(committed?'after':'before')+' binding commit recovers the matching credential',t=>{
 const f=fixture(t),before=f.read().secret;
 const script=`import fs from 'node:fs';import{syncBuiltinESMExports}from'node:module';
 const original=fs.${committed?'unlinkSync':'renameSync'};fs.${committed?'unlinkSync':'renameSync'}=(...args)=>{${committed?"if(String(args[0]).endsWith('.pending.json'))process.exit(87);":""}const result=original(...args);${committed?'':"if(String(args[1]).endsWith('aabbccddeeff.json'))process.exit(87);"}return result;};syncBuiltinESMExports();
 const{readForgeIdentity,writeForgeIdentity}=await import('./src/server/agent-forgejo-bindings.ts');const row=readForgeIdentity('aabbccddeeff',process.argv[1]);row.secret='after-crash-private';row.error='committed';writeForgeIdentity(row,process.argv[1]);`;
 const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script,f.data],{env:process.env,encoding:'utf8'});assert.equal(child.status,87,child.stderr);assert.ok(existsSync(f.file().replace('.json','.pending.json')));
 const restored=f.read();assert.equal(restored.secret,committed?'after-crash-private':before);assert.equal(restored.error,committed?'committed':undefined);assert.equal(existsSync(f.file().replace('.json','.pending.json')),false);
});

test('detach, reattach and worker removal retain recoverable metadata without remote calls',t=>{
 const f=fixture(t),r=new FloorRegistry(f.data);r.read();r.write([f.defs[1]]);assert.equal(JSON.parse(readFileSync(f.file(),'utf8')).login,'aop-'+f.ids[0]);f.sql(db=>assert.equal((db.prepare('SELECT count(*) n FROM agent_forgejo_bindings').get() as {n:number}).n,1));r.write(f.defs);assert.equal(f.read().repository,'offices/docs');
 const s=f.store();s.load();s.save([]);f.sql(db=>assert.equal((db.prepare('SELECT count(*) n FROM agent_forgejo_bindings').get() as {n:number}).n,1));assert.equal(JSON.parse(readFileSync(f.file(),'utf8')).role,'operator');
});

test('temporary and pending changes use scoped SQL while keeping passwords and tokens out of views',async t=>{
 const f=fixture(t),s=f.store(),rows=s.load();rows.push({...rows[0],id:'112233445566',deskId:'desk-2',name:'Temp',assignment:{role:'operator',tenure:'temporary'}});s.save(rows);
 const temporary=await assignForge('112233445566',f.defs[0],{role:'operator',tenure:'temporary'},f.data);assert.equal(temporary.status,'none');
 const pending=await assignForge('112233445566',{id:'docs'},{role:'supervisor',tenure:'permanent'},f.data);assert.equal(pending.status,'pending');assert.match(pending.error!,/repository privato/);assert.doesNotMatch(JSON.stringify(pending),/password|secret|token/);assert.equal(floorIdentities('docs',f.data).length,2);
});

test('historical removed identities remain revocable without becoming registered agents or receiving new grants',async t=>{
 const f=fixture(t),id='112233445566',row={...f.read(),id,login:'historical',status:'none',tenure:'permanent'};delete row.revision;delete row.userId;delete row.teamId;delete row.secret;
 writeFileSync(forgeIdentityFile(id),JSON.stringify(row));const identities=floorIdentities('docs',f.data);assert.equal(identities.find(r=>r.id===id)?.detached,true);
 await assert.rejects(assignForge(id,f.defs[0],{role:'operator',tenure:'permanent'},f.data),/non censito/);
 const{retireForge}=await import('../src/server/forgejo-agents.js');await retireForge(id,false,f.data);assert.equal(JSON.parse(readFileSync(forgeIdentityFile(id),'utf8')).tenure,'temporary');
 f.sql(db=>{assert.equal((db.prepare('SELECT count(*) n FROM agent_forgejo_bindings').get() as {n:number}).n,2);assert.equal(db.prepare('SELECT id FROM agents WHERE id=?').get(id),undefined);});
});

test('SQL-backed repository operations retain operator, supervisor, chief and own-repository guards',async t=>{
 const f=fixture(t),id=f.ids[0],requests:string[]=[];
 t.mock.method(globalThis,'fetch',async(input:unknown,init?:RequestInit)=>{const url=String(input);requests.push(url);assert.ok(url.startsWith('http://127.0.0.1:1234/api/v1/repos/offices/docs'));assert.equal((init?.headers as Record<string,string>).Authorization,'token token-private-fixture-0');return new Response(JSON.stringify(url.endsWith('/pulls')?{number:1,head:{sha:'a'.repeat(40)},html_url:'http://fixture/pr/1'}:{default_branch:'main'}),{status:200});});
 await assert.rejects(repositoryOperation(id,f.defs[0],{operation:'open',head:'draft',title:'Draft'},f.data),/Operatore/);
 let row=f.read();row.role='supervisor';writeForgeIdentity(row,f.data);await assert.rejects(repositoryOperation(id,f.defs[0],{operation:'merge',number:1,sha:'a'.repeat(40)},f.data),/Capo ufficio/);
 const pr=await repositoryOperation(id,f.defs[0],{operation:'open',head:'draft',title:'Draft'},f.data);assert.equal(pr?.number,1);
 row=f.read();row.role='chief';writeForgeIdentity(row,f.data);assert.equal(workerForge(id,f.defs[0],f.data).role,'chief');assert.throws(()=>workerForge(id,f.defs[1],f.data),/non disponibile/);assert.equal(requests.length,2);
});

test('a complete permanent-account provisioning and revocation persists every phase through scoped SQL',async t=>{
 const f=fixture(t),s=f.store(),rows=s.load(),id='112233445566';rows.push({...rows[0],id,deskId:'desk-2',name:'New permanent'});s.save(rows);
 const previous=process.env.AGENT_OFFICE_FORGEJO_AGENT_ADMIN,file=path.join(f.root,'admin-token');writeFileSync(file,'fixture-admin');process.env.AGENT_OFFICE_FORGEJO_AGENT_ADMIN=file;
 t.after(()=>{if(previous===undefined)delete process.env.AGENT_OFFICE_FORGEJO_AGENT_ADMIN;else process.env.AGENT_OFFICE_FORGEJO_AGENT_ADMIN=previous;});
 let login='',revoked=false;const calls:string[]=[];
 const response=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status});
 t.mock.method(globalThis,'fetch',async(input:unknown,init?:RequestInit)=>{
  const url=new URL(String(input)),route=url.pathname.replace('/api/v1',''),method=init?.method??'GET',body=init?.body?JSON.parse(String(init.body)):undefined;calls.push(method+' '+route);
  if(route==='/repos/offices/docs')return response({id:101,full_name:'offices/docs',private:true,default_branch:'main'});
  if(route==='/orgs/offices/teams')return response(['chief','operator'].map((role,i)=>({id:501+i,name:'aop-101-'+role,description:'Agent Office Palace / 101 / '+role,units_map:{'repo.code':'write',...(role==='chief'?{'repo.pulls':'write'}:{})}})));
  if(/^\/teams\/50[12]\/repos$/.test(route))return response([{id:101}]);
  if(route==='/repos/offices/docs/branch_protections/main')return response({enable_push:false,enable_merge_whitelist:true,merge_whitelist_teams:['aop-101-chief'],dismiss_stale_approvals:true,ignore_stale_approvals:true,required_approvals:1,block_on_rejected_reviews:true});
  if(route.startsWith('/users/'))return response(login?{id:99,login,is_admin:false}:{},login?200:404);
  if(route==='/admin/users'&&method==='POST'){login=body.username;assert.ok(body.password.length>=32);assert.equal(body.restricted,true);return response({id:99,login,is_admin:false});}
  if(route==='/user')return response({id:99});
  if(route==='/admin/users/'+login&&method==='PATCH'){if(body.prohibit_login)revoked=true;return response({});}
  if(route==='/teams/502/members/'+login)return response({});
  if(route==='/admin/users/'+login+'/tokens')return response(method==='POST'?{sha1:'fixture-created-private-token',id:88}:[{name:'office-worker',id:88}]);
  if(route==='/admin/users/'+login+'/tokens/88'&&method==='DELETE')return response({});
  assert.fail('Unexpected Forgejo route '+method+' '+route);
 });
 const view=await assignForge(id,f.defs[0],{role:'operator',tenure:'permanent'},f.data);assert.equal(view.status,'ready',view.error);assert.equal(workerForge(id,f.defs[0],f.data).role,'operator');
 const credential=JSON.parse(readFileSync(forgeIdentityFile(id),'utf8'));assert.deepEqual(Object.keys(credential).sort(),['id','password','secret']);assert.equal(credential.secret,'fixture-created-private-token');
 const{retireForge}=await import('../src/server/forgejo-agents.js');await retireForge(id,false,f.data);assert.equal(revoked,true);assert.equal(forgeView(id,f.data)?.status,'none');assert.equal(readForgeIdentity(id,f.data)?.secret,undefined);assert.ok(calls.some(r=>r.startsWith('DELETE ')));
});

test('the migration checksum is checked independently and custom SQL is not silently replaced',t=>{
 const f=fixture(t);f.sql(db=>db.prepare('UPDATE schema_migrations SET checksum=? WHERE version=7').run('0'.repeat(64)));assert.throws(()=>f.read(),/non riconosciuta/);
});
