import { exportForgeBindings } from './agent-forgejo-bindings.js';
import { officeSource } from './office-bindings.js';
import type Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { agentAssignment, type AgentAssignment } from '../shared/forgejo-agent.js';
import { cleanWorkerName, workerNameKey } from '../shared/worker-identity.js';
import { CHIEF_DESK, DESK_BY_ID } from '../shared/layout.js';
import { atomicConfigurationFile, privateDirectory, recoveryCopy, removeConfigurationFile } from './configuration-files.js';
import { openConfiguration } from './floor-registry.js';
import { AGENT_SETTING_FIELDS, agentSettings, hydrateAgentSettings, readAgentSettings, sameAgentSettings, writeAgentSettings, type AgentSettings } from './agent-settings.js';
import { CONTAINER_FIELDS, agentContainer, hydrateAgentContainers, readAgentContainers, sameAgentContainer, writeAgentContainer, type AgentContainer } from './agent-containers.js';

export const AGENTS_MIGRATION = `ALTER TABLE offices ADD COLUMN agents_revision INTEGER NOT NULL DEFAULT 0 CHECK(agents_revision >= 0);
CREATE TABLE agents (
  id TEXT PRIMARY KEY NOT NULL CHECK(length(id) BETWEEN 1 AND 100),
  office_id TEXT NOT NULL REFERENCES offices(id) ON DELETE RESTRICT,
  desk_id TEXT,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
  name_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('agent','shell')),
  role TEXT NOT NULL CHECK(role IN ('operator','supervisor','chief')),
  tenure TEXT NOT NULL CHECK(tenure IN ('temporary','permanent')),
  owner_id TEXT,
  position INTEGER NOT NULL CHECK(position >= 0),
  created_by TEXT NOT NULL,
  created_at REAL NOT NULL CHECK(created_at >= 0),
  revision INTEGER NOT NULL CHECK(revision > 0),
  UNIQUE(office_id,desk_id),
  UNIQUE(office_id,position),
  FOREIGN KEY(office_id,desk_id) REFERENCES office_desks(office_id,desk_id) ON DELETE RESTRICT,
  CHECK(role!='chief' OR kind='agent'),
  CHECK((role='chief')=(desk_id='chief-desk'))
) STRICT;
CREATE UNIQUE INDEX one_office_chief ON agents(office_id) WHERE role='chief';`;
export const AGENTS_CHECKSUM=createHash('sha256').update(AGENTS_MIGRATION).digest('hex');
export type WorkerSnapshot=Record<string,unknown> & {id:string};
interface Office {id:string;workspace:string;agents_revision:number}
interface Identity {
 id:string;office_id:string;desk_id:string|null;name:string;name_key:string;kind:'agent'|'shell';role:AgentAssignment['role'];
 tenure:AgentAssignment['tenure'];owner_id:string|null;position:number;created_by:string;created_at:number;revision:number;
}
const digest=(bytes:Buffer) => createHash('sha256').update(bytes).digest('hex');
const encoded=(value:unknown) => Buffer.from(JSON.stringify(value,null,2)+'\n');
const stateFile=(office:Pick<Office,'workspace'>) => path.join(office.workspace,'.agent-office','workers.json');
const pendingFile=(office:Office) => path.join(office.workspace,'.agent-office','workers.pending.json');
const identities=(db:Database.Database,id:string) => db.prepare('SELECT * FROM agents WHERE office_id=? ORDER BY position').all(id) as Identity[];
function snapshots(file:string):WorkerSnapshot[] {
 let stat;
 try{stat=lstatSync(file);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return [];throw error;}
 if (stat.isSymbolicLink() || !stat.isFile()) throw Error('Archivio agenti non valido');
 const value:unknown=JSON.parse(readFileSync(file,'utf8'));
 if (!Array.isArray(value) || value.some(w => !w || typeof w!=='object' || typeof w.id!=='string')) throw Error('Formato agenti non valido');
 if (new Set(value.map(w=>w.id)).size!==value.length) throw Error('Identificativi agenti duplicati');
 return value;
}
function preserved(dataDir:string,office:Pick<Office,'id'>,bytes:Buffer) {
 const base=path.join(dataDir,'configuration-backups'),dirs=[base,path.join(base,'agents'),path.join(base,'agents',office.id),path.join(base,'agents',office.id,digest(bytes).slice(0,24))];
 for(const dir of dirs)privateDirectory(dir);
 recoveryCopy(path.join(dirs.at(-1)!,'workers.json'),bytes);
}
function legacyAssignment(w:WorkerSnapshot,office:Office):AgentAssignment {
 if (w.assignment!==undefined) return agentAssignment(w.assignment);
 const runtime=process.env.AGENT_OFFICE_CODEX_RUNTIME;
 if(runtime && /^[a-f0-9]{12}$/.test(w.id)) {
  const file=path.join(runtime,'forgejo-identities',w.id+'.json');
  if(existsSync(file)) {
   if(lstatSync(file).isSymbolicLink())throw Error('Identita Forgejo non valida');
   const row=JSON.parse(readFileSync(file,'utf8'));
   if(row.floor!==office.id)throw Error('Identita Forgejo associata a un altro piano');
   return agentAssignment(row);
  }
 }
 return {role:'operator',tenure:'temporary'};
}
function identity(w:WorkerSnapshot,office:Office,assignment:AgentAssignment,position:number):Identity {
 const name=typeof w.name==='string'?cleanWorkerName(w.name):'Worker';
 const result:Identity={id:w.id,office_id:office.id,desk_id:typeof w.deskId==='string'?w.deskId:null,name,name_key:workerNameKey(name),
  kind:w.kind==='shell'?'shell':'agent',...assignment,owner_id:typeof w.owner==='string'&&w.owner?w.owner:null,position,
  created_by:typeof w.createdBy==='string'?w.createdBy:'?',created_at:typeof w.createdAt==='number'?w.createdAt:Date.now(),revision:1};
 if(!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/.test(result.id) || !name || name.length>100 || /[\x00-\x1f]/.test(name)
  || !result.desk_id || !DESK_BY_ID.has(result.desk_id) || !Number.isFinite(result.created_at) || result.created_at<0
  || (result.role==='chief' && result.kind!=='agent') || ((result.role==='chief')!==(result.desk_id===CHIEF_DESK.id))) throw Error('Identita o postazione agente non valida');
 return result;
}
function insert(db:Database.Database,row:Identity) {
 db.prepare(`INSERT INTO agents VALUES(@id,@office_id,@desk_id,@name,@name_key,@kind,@role,@tenure,@owner_id,@position,@created_by,@created_at,@revision)
  ON CONFLICT(id) DO UPDATE SET desk_id=excluded.desk_id,name=excluded.name,name_key=excluded.name_key,role=excluded.role,
  tenure=excluded.tenure,owner_id=excluded.owner_id,position=excluded.position,created_by=excluded.created_by,created_at=excluded.created_at,kind=excluded.kind,revision=excluded.revision
  WHERE agents.office_id=excluded.office_id`).run(row);
 const actual=db.prepare('SELECT office_id FROM agents WHERE id=?').get(row.id) as {office_id:string};
 if(actual.office_id!==row.office_id)throw Error('Agente associato a un altro piano');
}
function hydrate(rows:Identity[],saved:WorkerSnapshot[]):WorkerSnapshot[] {
 const byId=new Map(saved.map(w=>[w.id,w]));
 if(saved.some(w=>!rows.some(r=>r.id===w.id)) || rows.some(r=>!byId.has(r.id)))throw Error('Stato degli agenti non coerente con il registro SQL');
 return rows.map(r=>({...byId.get(r.id)!,id:r.id,deskId:r.desk_id!,name:r.name,kind:r.kind,owner:r.owner_id??undefined,
  createdBy:r.created_by,createdAt:r.created_at,assignment:{role:r.role,tenure:r.tenure}}));
}
/** Existing duplicate names follow the same deterministic suffix rule as the former startup reconciliation. */
export function initializeAgents(db:Database.Database,dataDir:string) {
 const offices=db.prepare(`SELECT id,workspace,agents_revision FROM ${officeSource(db)} WHERE agents_revision=0 ORDER BY position`).all() as Office[];
 const prepared:Identity[]=[];
 for(const office of offices) {
  if(!/^[a-z0-9-]{1,40}$/.test(office.id) || !path.isAbsolute(office.workspace))throw Error('Identita ufficio non valida');
  const file=stateFile(office),saved=snapshots(file);
  if(existsSync(file))preserved(dataDir,office,readFileSync(file));
  const rows=saved.map((w,i)=>identity(w,office,legacyAssignment(w,office),i));
  prepared.push(...rows);
 }
 const taken=new Set((db.prepare('SELECT name_key FROM agents').all() as {name_key:string}[]).map(r=>r.name_key));
 const reserved=new Set([...taken,...prepared.map(r=>r.name_key)]);
 prepared.sort((a,b)=>a.created_at-b.created_at || a.id.localeCompare(b.id));
 for(const row of prepared) {
  const base=row.name;let n=1;
  if(taken.has(row.name_key))do {
   const suffix=' ('+(++n)+')';row.name=base.slice(0,100-suffix.length)+suffix;row.name_key=workerNameKey(row.name);
  }while(reserved.has(row.name_key));
  taken.add(row.name_key);reserved.add(row.name_key);insert(db,row);
 }
 for(const office of offices)db.prepare('UPDATE offices SET agents_revision=1 WHERE id=?').run(office.id);
}

export function initializeAgentSettings(db:Database.Database,dataDir:string,onlyOffices?:ReadonlySet<string>) {
 for(const office of db.prepare(`SELECT id,workspace,agents_revision FROM ${officeSource(db)} ORDER BY position`).all() as Office[]) {
  if(onlyOffices&&!onlyOffices.has(office.id))continue;
  const rows=identities(db,office.id),saved=snapshots(stateFile(office));
  const joined=hydrate(rows,saved);
  if(existsSync(stateFile(office)))preserved(dataDir,office,readFileSync(stateFile(office)));
  for(const w of joined)if(!db.prepare('SELECT 1 FROM agent_settings WHERE agent_id=?').get(w.id))writeAgentSettings(db,agentSettings(w));
 }
}

export function initializeAgentContainers(db:Database.Database,dataDir:string,onlyOffices?:ReadonlySet<string>) {
 for(const office of db.prepare(`SELECT id,workspace,agents_revision FROM ${officeSource(db)} ORDER BY position`).all() as Office[]) {
  if(onlyOffices&&!onlyOffices.has(office.id))continue;
  const file=stateFile(office),saved=hydrateAgentSettings(readAgentSettings(db,office.id),hydrate(identities(db,office.id),snapshots(file)));
  if(existsSync(file))preserved(dataDir,office,readFileSync(file));
  for(const w of saved)writeAgentContainer(db,agentContainer(w));
 }
}

interface Pending {base:number;next:number;before:string|null;after:string}
/** Acquiring the SQLite write lock first prevents recovery from racing a live writer in another process. */
export function recoverAgentWrites(db:Database.Database) {
 for(const office of db.prepare(`SELECT id,workspace,agents_revision FROM ${officeSource(db)}`).all() as Office[]) {
  const pending=pendingFile(office);if(!existsSync(pending))continue;
  db.transaction(()=>{
   if(lstatSync(pending).isSymbolicLink())throw Error('Registro recupero agenti non valido');
   const p=JSON.parse(readFileSync(pending,'utf8')) as Pending;
   if(!Number.isSafeInteger(p.base) || p.base<1 || p.next!==p.base+1 || !/^[a-f0-9]{64}$/.test(p.after) || (p.before!==null && typeof p.before!=='string'))throw Error('Registro recupero agenti non valido');
   const revision=(db.prepare('SELECT agents_revision n FROM offices WHERE id=?').get(office.id) as {n:number}).n;
   const file=stateFile(office),current=existsSync(file)?readFileSync(file):undefined;
   if(existsSync(file)&&lstatSync(file).isSymbolicLink())throw Error('Archivio agenti non valido');
   if(revision===p.base) {
    const before=p.before===null?undefined:Buffer.from(p.before,'base64');
    if(current && digest(current)!==p.after && (!before || !current.equals(before)))throw Error('Stato agenti modificato esternamente: recupero interrotto');
    if(before)atomicConfigurationFile(file,before);else if(current)unlinkSync(file);
   } else if(revision!==p.next || !current || digest(current)!==p.after)throw Error('Recupero agenti non coerente con il database');
   removeConfigurationFile(pending);
  }).immediate();
 }
}

export function exportDetachedAgents(db:Database.Database,dataDir:string,office:Pick<Office,'id'|'workspace'>) {
 const rows=identities(db,office.id),file=stateFile(office);
 if(!rows.length&&!existsSync(file))return;
 const joined=hydrateAgentContainers(readAgentContainers(db,office.id),hydrateAgentSettings(readAgentSettings(db,office.id),hydrate(rows,snapshots(file)))),bytes=encoded(joined);
 preserved(dataDir,office,bytes);
 if(existsSync(path.dirname(file)))atomicConfigurationFile(file,bytes);
 exportForgeBindings(db,dataDir,office.id);
 db.prepare('DELETE FROM agent_containers WHERE agent_id IN (SELECT id FROM agents WHERE office_id=?)').run(office.id);
 db.prepare('DELETE FROM agent_settings WHERE agent_id IN (SELECT id FROM agents WHERE office_id=?)').run(office.id);
 db.prepare('DELETE FROM agents WHERE office_id=?').run(office.id);
}

/** The low-level provider manager can still use a standalone JSON adapter; registered floors always use this store. */
export class AgentRegistry {
 private revision?:number;
 private office?:Office;
 private last:Identity[]=[];
 private settings:AgentSettings[]=[];
 private containers:AgentContainer[]=[];
 constructor(private dataDir:string,private officeId:string) {}
 get configurationDir(){return this.dataDir;}
 load():WorkerSnapshot[] {
  const db=openConfiguration(this.dataDir);
  try {
   const office=db.prepare(`SELECT id,workspace,agents_revision FROM ${officeSource(db)} WHERE id=?`).get(this.officeId) as Office|undefined;
   if(!office)throw Error('Ufficio non registrato');
   const rows=identities(db,this.officeId),settings=readAgentSettings(db,this.officeId),containers=readAgentContainers(db,this.officeId),result=hydrateAgentContainers(containers,hydrateAgentSettings(settings,hydrate(rows,snapshots(stateFile(office)))));
   this.office=office;this.revision=office.agents_revision;this.last=rows;this.settings=settings;this.containers=containers;return result;
  }finally{db.close();}
 }
 save(saved:WorkerSnapshot[]) {
  if(!this.office || this.revision===undefined)throw Error('Leggere gli agenti prima di salvarli');
  const db=openConfiguration(this.dataDir),file=stateFile(this.office);
  try {
   const current=db.prepare(`SELECT id,workspace,agents_revision FROM ${officeSource(db)} WHERE id=?`).get(this.officeId) as Office|undefined;
   if(!current || current.workspace!==this.office.workspace) {
    // A closing manager may finish writing session state after its checkout was detached or moved.
    const ids=new Set(saved.map(w=>w.id));
    atomicConfigurationFile(file,encoded(hydrate(this.last.filter(r=>ids.has(r.id)),saved)));return;
   }
   if(current.agents_revision!==this.revision)throw Error('Configurazione agenti cambiata: aggiornare prima di salvare');
   const rows=saved.map((w,i)=>identity(w,current,agentAssignment(w.assignment??{role:'operator',tenure:'temporary'}),i));
   const previous=new Map(this.last.map(r=>[r.id,r]));
   for(const row of rows)row.revision=previous.get(row.id)?.revision??1;
   const sorted=[...rows].sort((a,b)=>a.id.localeCompare(b.id));
   const settings=saved.map(agentSettings),previousSettings=new Map(this.settings.map(r=>[r.agent_id,r]));
   const containers=saved.map(agentContainer),previousContainers=new Map(this.containers.map(r=>[r.agent_id,r]));
   const changed=JSON.stringify(sorted)!==JSON.stringify([...this.last].sort((a,b)=>a.id.localeCompare(b.id)))
    || settings.length!==this.settings.length || settings.some(r=>!sameAgentSettings(previousSettings.get(r.agent_id),r))
    || containers.length!==this.containers.length || containers.some(r=>!sameAgentContainer(previousContainers.get(r.agent_id),r));
   const payload=saved.map(w=>{const out={...w};for(const key of ['deskId','name','kind','owner','createdBy','createdAt','assignment',...AGENT_SETTING_FIELDS,...CONTAINER_FIELDS])delete out[key];return out;});
   const bytes=encoded(payload);
   if(!changed){atomicConfigurationFile(file,bytes);return;}
   const before=existsSync(file)?readFileSync(file):undefined, pending=pendingFile(current);
   let committed=false;
   try {
    db.transaction(()=>{
     if((db.prepare('SELECT agents_revision n FROM offices WHERE id=?').get(this.officeId) as {n:number}).n!==this.revision)throw Error('Configurazione agenti cambiata');
     const journal:Pending={base:this.revision!,next:this.revision!+1,before:before?.toString('base64')??null,after:digest(bytes)};
     if(existsSync(pending))throw Error('Recupero precedente degli agenti da completare');
     atomicConfigurationFile(pending,encoded(journal));
     const ids=new Set(rows.map(r=>r.id));
     for(const row of this.last)if(!ids.has(row.id)) {
      exportForgeBindings(db,this.dataDir,this.officeId,row.id);
      db.prepare('DELETE FROM agent_containers WHERE agent_id=?').run(row.id);
      db.prepare('DELETE FROM agent_settings WHERE agent_id=?').run(row.id);
      db.prepare('DELETE FROM agents WHERE id=? AND office_id=?').run(row.id,this.officeId);
     }
     // Unique names/seats and the chief slot are released only inside this transaction, for safe swaps.
     const offset=Math.max(0,...this.last.map(r=>r.position))+rows.length+1;
     db.prepare("UPDATE agents SET desk_id=NULL,role='operator',name_key=?||id,position=position+? WHERE office_id=?").run('@pending-'+randomUUID()+'-',offset,this.officeId);
     for(const row of rows) {
      row.revision=(previous.get(row.id)?.revision??0)+1;insert(db,row);
     }
     for(const row of settings) {
      const old=previousSettings.get(row.agent_id);
      if(!sameAgentSettings(old,row)){row.revision=(old?.revision??0)+1;writeAgentSettings(db,row);}
     }
     for(const row of containers) {
      const old=previousContainers.get(row.agent_id);
      if(!sameAgentContainer(old,row)){row.revision=(old?.revision??0)+1;writeAgentContainer(db,row);}
     }
     atomicConfigurationFile(file,bytes);
     db.prepare('UPDATE offices SET agents_revision=agents_revision+1 WHERE id=?').run(this.officeId);
    }).immediate();
    committed=true;this.revision++;this.last=identities(db,this.officeId);this.settings=readAgentSettings(db,this.officeId);this.containers=readAgentContainers(db,this.officeId);
   } finally {
    if(!committed && existsSync(pending))recoverAgentWrites(db);
    if(committed && existsSync(pending)) {
     try{removeConfigurationFile(pending);}catch(error){console.error('agent-office: recupero agenti da completare:',(error as Error).message);}
    }
   }
  }finally{db.close();}
 }
}
