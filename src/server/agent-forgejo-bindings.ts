import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { agentAssignment, type AgentForgeView } from '../shared/forgejo-agent.js';
import { repositoryName, serverUrl } from './connections/store.js';
import { atomicConfigurationFile, privateDirectory, recoveryCopy, removeConfigurationFile } from './configuration-files.js';
import { openConfiguration } from './floor-registry.js';

export interface ForgeIdentity extends AgentForgeView {
 id:string;floor:string;password:string;login:string;userId?:number;teamId?:number;tokenId?:number;secret?:string;
 repositoryId?:number;issuer?:string;revision?:number;
}
export const FORGE_BINDINGS_MIGRATION=`CREATE TABLE agent_forgejo_bindings (
 agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
 issuer TEXT,login TEXT NOT NULL,user_id INTEGER CHECK(user_id>0),team_id INTEGER CHECK(team_id>0),
 token_id INTEGER CHECK(token_id>0),repository TEXT,repository_id INTEGER CHECK(repository_id>0),
 role TEXT NOT NULL CHECK(role IN ('operator','supervisor','chief')),
 tenure TEXT NOT NULL CHECK(tenure IN ('temporary','permanent')),
 status TEXT NOT NULL CHECK(status IN ('none','pending','ready')),error TEXT,
 credential_ref TEXT NOT NULL UNIQUE CHECK(credential_ref=agent_id||'.json'),
 revision INTEGER NOT NULL CHECK(revision>0),
 UNIQUE(issuer,login),UNIQUE(issuer,user_id),
 CHECK(status!='ready' OR (tenure='permanent' AND issuer IS NOT NULL AND user_id IS NOT NULL
  AND team_id IS NOT NULL AND token_id IS NOT NULL AND repository IS NOT NULL AND repository_id IS NOT NULL))
) STRICT;`;
export const FORGE_BINDINGS_CHECKSUM=createHash('sha256').update(FORGE_BINDINGS_MIGRATION).digest('hex');
const fields=['issuer','login','userId','teamId','tokenId','repository','repositoryId','role','tenure','status','error'] as const;
const columns=['issuer','login','user_id','team_id','token_id','repository','repository_id','role','tenure','status','error'] as const;
type Row={agent_id:string;credential_ref:string;revision:number}&Record<typeof columns[number],string|number|null>;
const bytes=(value:unknown)=>Buffer.from(JSON.stringify(value,null,2)+'\n');
const hash=(value:Buffer)=>createHash('sha256').update(value).digest('hex');
export function forgeIdentityDirectory() {
 const root=process.env.AGENT_OFFICE_CODEX_RUNTIME;
 if(!root||!path.isAbsolute(root))throw Error('Runtime degli agenti non configurato');
 return path.join(root,'forgejo-identities');
}
export function forgeIdentityFile(id:string) {
 if(!/^[a-f0-9]{12}$/.test(id))throw Error('Identificativo agente non valido');
 return path.join(forgeIdentityDirectory(),id+'.json');
}
function raw(file:string):Buffer|undefined {
 if(!existsSync(file))return;
 if(lstatSync(file).isSymbolicLink()||!lstatSync(file).isFile())throw Error('Archivio credenziale Forgejo non valido');
 return readFileSync(file);
}
function privateRecord(id:string):ForgeIdentity|undefined {
 const data=raw(forgeIdentityFile(id));if(!data)return;
 const row=JSON.parse(data.toString('utf8'));
 if(!row||Array.isArray(row)||row.id!==id||typeof row.password!=='string'||(row.secret!==undefined&&typeof row.secret!=='string'))throw Error('Credenziale Forgejo non valida');
 return row;
}
function metadata(row:ForgeIdentity):Row {
 forgeIdentityFile(row.id);agentAssignment(row);
 if(typeof row.password!=='string'||(row.secret!==undefined&&typeof row.secret!=='string'))throw Error('Credenziale Forgejo non valida');
 if(!row.floor||!['none','pending','ready'].includes(row.status)||typeof row.login!=='string'||!/^[\w.-]{1,100}$/.test(row.login))throw Error('Identita Forgejo non valida');
 for(const key of ['userId','teamId','tokenId','repositoryId'] as const)if(row[key]!==undefined&&(!Number.isSafeInteger(row[key])||row[key]!<=0))throw Error('Identita Forgejo non valida');
 if(row.issuer!==undefined&&(typeof row.issuer!=='string'||serverUrl(row.issuer)!==row.issuer))throw Error('Server Forgejo non valido');
 if(row.repository!==undefined&&(typeof row.repository!=='string'||repositoryName(row.repository)!==row.repository))throw Error('Repository Forgejo non valido');
 if(row.error!==undefined&&typeof row.error!=='string')throw Error('Stato Forgejo non valido');
 if(row.status==='ready'&&(!row.password||!row.secret||row.tenure!=='permanent'||!row.issuer||!row.userId||!row.teamId||!row.tokenId||!row.repository||!row.repositoryId))throw Error('Collegamento Forgejo incompleto');
 return Object.fromEntries([['agent_id',row.id],['credential_ref',row.id+'.json'],['revision',row.revision??1],...fields.map((key,i)=>[columns[i],row[key]??null])]) as Row;
}
function get(db:Database.Database,id:string) {return db.prepare('SELECT * FROM agent_forgejo_bindings WHERE agent_id=?').get(id) as Row|undefined;}
function put(db:Database.Database,row:Row) {
 db.prepare(`INSERT INTO agent_forgejo_bindings VALUES(@agent_id,@issuer,@login,@user_id,@team_id,@token_id,@repository,@repository_id,@role,@tenure,@status,@error,@credential_ref,@revision)
 ON CONFLICT(agent_id) DO UPDATE SET ${[...columns,'credential_ref','revision'].map(k=>k+'=excluded.'+k).join(',')}`).run(row);
}
function joined(db:Database.Database,row:Row):ForgeIdentity {
 const parent=db.prepare('SELECT office_id FROM agents WHERE id=?').get(row.agent_id) as {office_id:string}|undefined;
 if(!parent||row.credential_ref!==row.agent_id+'.json')throw Error('Riferimento Forgejo non valido');
 const secret=privateRecord(row.agent_id);if(!secret)throw Error('Credenziale Forgejo non disponibile');
 const value:Record<string,unknown>={...secret,id:row.agent_id,floor:parent.office_id,revision:row.revision};
 for(let i=0;i<fields.length;i++) {delete value[fields[i]];if(row[columns[i]]!==null)value[fields[i]]=row[columns[i]];}
 const identity=value as unknown as ForgeIdentity;metadata(identity);return identity;
}
function preserve(dataDir:string,id:string,data:Buffer) {
 const root=path.join(dataDir,'configuration-backups'),parent=path.join(root,'forgejo-bindings'),folder=path.join(parent,id+'-'+hash(data).slice(0,24));
 for(const dir of [root,parent,folder])privateDirectory(dir);
 recoveryCopy(path.join(folder,'identity.json'),data);
}
export function initializeForgeBindings(db:Database.Database,dataDir:string,onlyOffices?:ReadonlySet<string>) {
 if(!process.env.AGENT_OFFICE_CODEX_RUNTIME)return;
 for(const parent of db.prepare('SELECT id,office_id FROM agents').all() as {id:string;office_id:string}[]) {
  if(onlyOffices&&!onlyOffices.has(parent.office_id)||!/^[a-f0-9]{12}$/.test(parent.id))continue;
  const row=privateRecord(parent.id);if(!row)continue;
  if(row.floor!==parent.office_id)throw Error('Identita Forgejo associata a un altro piano');
  preserve(dataDir,parent.id,raw(forgeIdentityFile(parent.id))!);put(db,metadata(row));
 }
}
/** Recover under the SQL write lock; a journal never grants access or contains an authoritative binding. */
export function recoverForgeWrites(db:Database.Database) {
 if(!process.env.AGENT_OFFICE_CODEX_RUNTIME||!existsSync(forgeIdentityDirectory()))return;
 for(const name of readdirSync(forgeIdentityDirectory()).filter(n=>/^[a-f0-9]{12}\.pending\.json$/.test(n))) {
  const file=path.join(forgeIdentityDirectory(),name),id=name.slice(0,12),target=forgeIdentityFile(id);
  db.transaction(()=>{
   const p=JSON.parse(raw(file)!.toString('utf8'));
   if(p.database!==path.resolve(db.name))throw Error('Journal Forgejo associato a un altra installazione');
   if(!Number.isSafeInteger(p.base)||p.base<0||p.next!==p.base+1||(p.before!==null&&typeof p.before!=='string')||!/^[a-f0-9]{64}$/.test(p.after))throw Error('Journal Forgejo non valido');
   const revision=get(db,id)?.revision??0,current=raw(target),before=p.before===null?undefined:Buffer.from(p.before,'base64');
   if(revision===p.base) {
    if(current&&hash(current)!==p.after&&(!before||!current.equals(before)))throw Error('Credenziale Forgejo modificata esternamente');
    if(before)atomicConfigurationFile(target,before);else if(current)removeConfigurationFile(target);
   }else if(revision!==p.next||!current||hash(current)!==p.after)throw Error('Recupero Forgejo non coerente');
   removeConfigurationFile(file);
  }).immediate();
 }
}
export function readForgeIdentity(id:string,dataDir?:string):ForgeIdentity|undefined {
 forgeIdentityFile(id);
 if(!dataDir)return privateRecord(id);
 const db=openConfiguration(dataDir);
 try {
  const row=get(db,id);if(row)return joined(db,row);
  if(privateRecord(id))throw Error('Collegamento Forgejo non censito');
  return undefined;
 }finally{db.close();}
}
export function writeForgeIdentity(row:ForgeIdentity,dataDir?:string) {
 const file=forgeIdentityFile(row.id);privateDirectory(forgeIdentityDirectory());
 if(!dataDir){atomicConfigurationFile(file,bytes(row));return;}
 const db=openConfiguration(dataDir),pending=file.replace(/\.json$/,'.pending.json');let committed=false;
 try {
  const parent=db.prepare('SELECT office_id FROM agents WHERE id=?').get(row.id) as {office_id:string}|undefined;
  if(parent?.office_id!==row.floor)throw Error('Agente associato a un altro piano o non registrato');
  const value=metadata(row),before=raw(file),payload={...row} as unknown as Record<string,unknown>;
  for(const key of [...fields,'floor','revision','username'])delete payload[key];
  const after=bytes(payload);
  db.transaction(()=>{
   const previous=get(db,row.id),revision=previous?.revision??0;
   if((row.revision??0)!==revision)throw Error('Collegamento Forgejo cambiato: aggiornare prima di salvare');
   if(existsSync(pending)||!((raw(file)??Buffer.alloc(0)).equals(before??Buffer.alloc(0))))throw Error('Credenziale Forgejo modificata esternamente');
   value.revision=revision+1;
   atomicConfigurationFile(pending,bytes({database:path.resolve(db.name),base:revision,next:value.revision,before:before?.toString('base64')??null,after:hash(after)}));
   put(db,value);atomicConfigurationFile(file,after);
  }).immediate();
  committed=true;row.revision=value.revision;
 }finally{
  try {
   if(!committed&&existsSync(pending))recoverForgeWrites(db);
   if(committed&&existsSync(pending))try{removeConfigurationFile(pending);}catch{console.error('agent-office: recupero Forgejo da completare');}
  }finally{db.close();}
 }
}
export function forgeBindingIds(dataDir:string,officeId:string):string[] {
 const db=openConfiguration(dataDir);try{
  const ids=(db.prepare('SELECT b.agent_id FROM agent_forgejo_bindings b JOIN agents a ON a.id=b.agent_id WHERE a.office_id=?').all(officeId) as {agent_id:string}[]).map(r=>r.agent_id);
  if(process.env.AGENT_OFFICE_CODEX_RUNTIME)for(const r of db.prepare('SELECT id FROM agents WHERE office_id=?').all(officeId) as {id:string}[])
   if(/^[a-f0-9]{12}$/.test(r.id)&&existsSync(forgeIdentityFile(r.id))&&!ids.includes(r.id))throw Error('Collegamento Forgejo non censito');
  return ids;
 }finally{db.close();}
}
/** Old removed workers may still need revocation during a later explicit floor operation. They cannot receive a new SQL grant. */
export function detachedForgeIds(dataDir:string):string[] {
 if(!process.env.AGENT_OFFICE_CODEX_RUNTIME||!existsSync(forgeIdentityDirectory()))return [];
 const db=openConfiguration(dataDir);
 try {
  const known=new Set((db.prepare('SELECT id FROM agents').all() as {id:string}[]).map(r=>r.id));
  return readdirSync(forgeIdentityDirectory()).filter(n=>/^[a-f0-9]{12}\.json$/.test(n)&&!known.has(n.slice(0,-5))).map(n=>n.slice(0,-5));
 }finally{db.close();}
}
/** Retained checkout/identity material can be attached again or consumed by schema6. SQL remains authoritative on failed deletion. */
export function exportForgeBindings(db:Database.Database,dataDir:string,officeId:string,agentId?:string) {
 const rows=db.prepare('SELECT b.* FROM agent_forgejo_bindings b JOIN agents a ON a.id=b.agent_id WHERE a.office_id=?').all(officeId) as Row[];
 for(const row of rows) {
  if(agentId&&agentId!==row.agent_id)continue;
  const identity=joined(db,row);delete identity.revision;const data=bytes(identity);
  preserve(dataDir,row.agent_id,data);atomicConfigurationFile(forgeIdentityFile(row.agent_id),data);
  db.prepare('DELETE FROM agent_forgejo_bindings WHERE agent_id=?').run(row.agent_id);
 }
}
