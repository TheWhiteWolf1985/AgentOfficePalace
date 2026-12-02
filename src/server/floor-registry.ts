import { FORGE_BINDINGS_MIGRATION, FORGE_BINDINGS_CHECKSUM, initializeForgeBindings, recoverForgeWrites } from './agent-forgejo-bindings.js';
import { CONTAINERS_MIGRATION, CONTAINERS_CHECKSUM } from './agent-containers.js';
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, existsSync, lstatSync, openSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { MAX_FLOORS, normalizeRepo } from '../shared/floors.js';
import type { FloorPlan } from '../shared/floorplan.js';
import { privateDirectory, recoveryCopy, retireVerified } from './configuration-files.js';
import { DESKS_MIGRATION, DESKS_CHECKSUM, exportDetachedPlan, initializeOfficePlans, readOfficePlan, retireOfficePlans, writeOfficePlan } from './office-desks.js';
import { AGENTS_MIGRATION, AGENTS_CHECKSUM, exportDetachedAgents, initializeAgents, initializeAgentSettings, initializeAgentContainers, recoverAgentWrites } from './agent-registry.js';
import { SETTINGS_MIGRATION, SETTINGS_CHECKSUM } from './agent-settings.js';
import { assertOfficeBindings, BINDINGS_CHECKSUM, migrateOfficeBindings, officeSource, writeOfficeBinding } from './office-bindings.js';

/** Public office definition; persisted identity and local bindings are joined by stable ID. */
export interface FloorDef {
  id: string;
  name: string;
  /** owner/name on GitHub. */
  repo?: string;
  /** Immutable identity on the configured private Forgejo. */
  forgejoId?: number;
  dir: string;
  palette: number;
  addedBy: string;
  addedAt: number;
}

export const CONFIGURATION_SCHEMA = 7;
export const CONFIGURATION_DATABASE = 'configuration.sqlite3';
/** Exact rows protected by compensation, including settings checked before remote awaits. */
export function officeImportRows(db: Database.Database, officeId: string): string {
  return JSON.stringify(['offices','office_desks','agents','agent_settings','office_bindings','agent_containers','agent_forgejo_bindings'].map(table=>{
    const filter=table==='offices'?'id=?':['agent_settings','agent_containers','agent_forgejo_bindings'].includes(table)
      ? 'agent_id IN (SELECT id FROM agents WHERE office_id=?)':'office_id=?';
    return db.prepare('SELECT * FROM '+table+' WHERE '+filter+' ORDER BY 1,2').all(officeId);
  }));
}
const migration = `CREATE TABLE offices (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
  workspace TEXT NOT NULL UNIQUE,
  repository TEXT,
  forgejo_id INTEGER,
  palette INTEGER NOT NULL CHECK(palette >= 0),
  position INTEGER NOT NULL UNIQUE CHECK(position >= 0),
  added_by TEXT NOT NULL,
  added_at REAL NOT NULL CHECK(added_at >= 0),
  revision INTEGER NOT NULL CHECK(revision > 0)
) STRICT;`;
const checksum = createHash('sha256').update(migration).digest('hex');
const ledger = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY CHECK(version > 0),
  name TEXT NOT NULL UNIQUE CHECK(length(trim(name)) BETWEEN 1 AND 120),
  checksum TEXT NOT NULL CHECK(length(checksum) = 64 AND checksum NOT GLOB '*[^0-9a-f]*'),
  applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
) STRICT;`;

interface Row {
  id: string; name: string; workspace: string; repository: string | null; forgejo_id: number | null;
  palette: number; position: number; added_by: string; added_at: number; revision: number;
}
const rows = (db: Database.Database) => db.prepare(`SELECT id,name,workspace,repository,forgejo_id,palette,position,added_by,added_at,revision${(db.pragma('user_version',{simple:true}) as number)>=5?',binding_revision':''} FROM ${officeSource(db)} ORDER BY position`).all() as Row[];
const definition = (r: Row): FloorDef => ({ id:r.id, name:r.name, dir:r.workspace, ...(r.repository !== null && {repo:r.repository}),
  ...(r.forgejo_id !== null && {forgejoId:r.forgejo_id}), palette:r.palette, addedBy:r.added_by, addedAt:r.added_at });

function validate(defs: FloorDef[]) {
  if (defs.length > MAX_FLOORS) throw Error('Il registro supera il numero massimo di uffici');
  const ids = new Set<string>(), dirs = new Set<string>();
  for (const d of defs) {
    if (!d || typeof d.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(d.id) || ids.has(d.id)) throw Error('Identificativo ufficio non valido o duplicato');
    if (typeof d.dir !== 'string' || !path.isAbsolute(d.dir) || dirs.has(path.resolve(d.dir))) throw Error('Workspace ufficio non valido o duplicato');
    if (typeof d.name !== 'string' || !d.name.length || d.name.length > 100 || /[\x00-\x1f]/.test(d.name)) throw Error('Nome ufficio non valido');
    if (!Number.isSafeInteger(d.palette) || d.palette < 0 || !Number.isFinite(d.addedAt) || d.addedAt < 0 || typeof d.addedBy !== 'string') throw Error('Metadati ufficio non validi');
    if (d.forgejoId !== undefined && (!Number.isSafeInteger(d.forgejoId) || d.forgejoId < 0)) throw Error('Identita Forgejo non valida');
    if (d.repo !== undefined && d.repo !== '' && normalizeRepo(d.repo) !== d.repo) throw Error('Repository ufficio non valido');
    ids.add(d.id); dirs.add(path.resolve(d.dir));
  }
}

/** Legacy defaults match the former reader, but invalid/duplicate records never disappear silently. */
function legacy(file: string): FloorDef[] {
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!Array.isArray(value)) throw Error('Il registro JSON degli uffici deve essere un elenco');
  const now = Date.now();
  const defs = value.map((s: Partial<FloorDef> | null): FloorDef => {
    if (!s || typeof s.dir !== 'string') throw Error('Record ufficio JSON non valido');
    const repo = normalizeRepo(s.repo);
    if (s.repo && !repo) throw Error('Repository JSON non valido');
    return { id:s.id!, dir:s.dir, name:typeof s.name === 'string' && s.name ? s.name.slice(0,100) : path.basename(s.dir),
      ...(repo && {repo}), ...(s.forgejoId !== undefined && {forgejoId:s.forgejoId}),
      palette:Number.isInteger(s.palette) && s.palette! >= 0 ? s.palette! : 0,
      addedBy:typeof s.addedBy === 'string' ? s.addedBy : '?', addedAt:typeof s.addedAt === 'number' ? s.addedAt : now };
  });
  validate(defs);
  return defs;
}

function recoveryDirectory(dataDir: string, bytes: Buffer) {
  return path.join(dataDir, 'configuration-backups', 'offices-v0-' + createHash('sha256').update(bytes).digest('hex').slice(0,24));
}
function retireLegacy(dataDir: string) {
  const file = path.join(dataDir, 'floors.json');
  if (!existsSync(file)) return;
  const bytes = readFileSync(file), copy = path.join(recoveryDirectory(dataDir,bytes), 'floors.json');
  // The committed database is authoritative; only the byte-for-byte private recovery copy remains.
  retireVerified(file,copy);
}

function insertLegacy(db: Database.Database, d: FloorDef, position: number, revision: number) {
  db.prepare(`INSERT INTO offices(id,name,workspace,repository,forgejo_id,palette,position,added_by,added_at,revision) VALUES (@id,@name,@workspace,@repository,@forgejo_id,@palette,@position,@added_by,@added_at,@revision)
    ON CONFLICT(id) DO UPDATE SET name=excluded.name,workspace=excluded.workspace,repository=excluded.repository,
      forgejo_id=excluded.forgejo_id,palette=excluded.palette,position=excluded.position,added_by=excluded.added_by,
      added_at=excluded.added_at,revision=excluded.revision`).run({ id:d.id,name:d.name,workspace:d.dir,repository:d.repo ?? null,
    forgejo_id:d.forgejoId ?? null,palette:d.palette,position,added_by:d.addedBy,added_at:d.addedAt,revision });
}

export function openConfiguration(dataDir: string): Database.Database {
  privateDirectory(dataDir);
  const file = path.join(dataDir,CONFIGURATION_DATABASE);
  if (!existsSync(file)) { const fd = openSync(file,'wx',0o600); closeSync(fd); }
  if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()) throw Error('File database configurazione non valido');
  if (process.platform !== 'win32') chmodSync(file,0o600);
  const db = new Database(file,{timeout:5000});
  try {
    const version = db.pragma('user_version',{simple:true}) as number;
    if (version > CONFIGURATION_SCHEMA) throw Error('Database configurazione piu recente del programma: downgrade non consentito');
    db.pragma('foreign_keys = ON'); db.pragma('journal_mode = WAL'); db.pragma('synchronous = FULL');
    if (version === 0) {
      const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as {name:string}[];
      if (tables.some(t => t.name !== 'schema_migrations')) throw Error('Database non riconosciuto: migrazione interrotta');
      const source = path.join(dataDir,'floors.json');
      if (existsSync(source) && lstatSync(source).isSymbolicLink()) throw Error('Il registro JSON non puo essere un collegamento');
      const bytes = existsSync(source) ? readFileSync(source) : undefined;
      const defs = bytes ? legacy(source) : [];
      if (bytes) {
        const parent = path.join(dataDir,'configuration-backups'), backup = recoveryDirectory(dataDir,bytes);
        privateDirectory(parent); privateDirectory(backup);
        recoveryCopy(path.join(backup,'floors.json'),bytes);
        const snapshot = path.join(backup,'configuration-before.sqlite3');
        if (existsSync(snapshot) && (!lstatSync(snapshot).isFile() || lstatSync(snapshot).isSymbolicLink())) throw Error('Copia di recupero database non valida');
        if (!existsSync(snapshot)) recoveryCopy(snapshot,db.serialize());
      }
      db.transaction(() => {
        db.exec(ledger);
        if ((db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as {n:number}).n !== 0)
          throw Error('Registro migrazioni incoerente');
        if (bytes && !readFileSync(source).equals(bytes)) throw Error('Registro JSON cambiato durante la migrazione');
        db.exec(migration);
        defs.forEach((d,i) => insertLegacy(db,d,i,1));
        const imported = rows(db).map(definition);
        if (!isDeepStrictEqual(imported,defs)) throw Error('Confronto uffici migrati non riuscito');
        db.prepare('INSERT INTO schema_migrations(version,name,checksum) VALUES(1,?,?)').run('offices',checksum);
        db.pragma('user_version = 1');
      }).immediate();
    }
    const applied = db.prepare('SELECT name,checksum FROM schema_migrations WHERE version=1').get() as {name:string;checksum:string} | undefined;
    if (applied?.name !== 'offices' || applied.checksum !== checksum) throw Error('Migrazione uffici non riconosciuta');
    if ((db.pragma('user_version',{simple:true}) as number)===1) {
      if (version===1 || rows(db).length) {
        const bytes=db.serialize(), parent=path.join(dataDir,'configuration-backups');
        privateDirectory(parent);
        const backup=path.join(parent,'office-desks-v1-'+createHash('sha256').update(bytes).digest('hex').slice(0,24));
        privateDirectory(backup);recoveryCopy(path.join(backup,'configuration-before.sqlite3'),bytes);
      }
      db.transaction(() => {
        db.exec(DESKS_MIGRATION);
        initializeOfficePlans(db,dataDir);
        db.prepare('INSERT INTO schema_migrations(version,name,checksum) VALUES(2,?,?)').run('office_desks',DESKS_CHECKSUM);
        db.pragma('user_version = 2');
      }).immediate();
    }
    const desks=db.prepare('SELECT name,checksum FROM schema_migrations WHERE version=2').get() as {name:string;checksum:string}|undefined;
    if (desks?.name!=='office_desks' || desks.checksum!==DESKS_CHECKSUM) throw Error('Migrazione postazioni non riconosciuta');
    if((db.pragma('user_version',{simple:true}) as number)===2) {
      if(version>=2 || rows(db).length) {
        const bytes=db.serialize(),parent=path.join(dataDir,'configuration-backups');privateDirectory(parent);
        const backup=path.join(parent,'agents-v2-'+createHash('sha256').update(bytes).digest('hex').slice(0,24));
        privateDirectory(backup);recoveryCopy(path.join(backup,'configuration-before.sqlite3'),bytes);
      }
      db.transaction(()=>{
        db.exec(AGENTS_MIGRATION);initializeAgents(db,dataDir);
        db.prepare('INSERT INTO schema_migrations(version,name,checksum) VALUES(3,?,?)').run('agents',AGENTS_CHECKSUM);
        db.pragma('user_version=3');
      }).immediate();
    }
    const agents=db.prepare('SELECT name,checksum FROM schema_migrations WHERE version=3').get() as {name:string;checksum:string}|undefined;
    if(agents?.name!=='agents'||agents.checksum!==AGENTS_CHECKSUM)throw Error('Migrazione agenti non riconosciuta');
    recoverAgentWrites(db);
    if((db.pragma('user_version',{simple:true}) as number)===3) {
      if(version>=3 || rows(db).length) {
        const bytes=db.serialize(),parent=path.join(dataDir,'configuration-backups');privateDirectory(parent);
        const backup=path.join(parent,'agent-settings-v3-'+createHash('sha256').update(bytes).digest('hex').slice(0,24));
        privateDirectory(backup);recoveryCopy(path.join(backup,'configuration-before.sqlite3'),bytes);
      }
      db.transaction(()=>{
        db.exec(SETTINGS_MIGRATION);initializeAgentSettings(db,dataDir);
        db.prepare('INSERT INTO schema_migrations(version,name,checksum) VALUES(4,?,?)').run('agent_settings',SETTINGS_CHECKSUM);
        db.pragma('user_version=4');
      }).immediate();
    }
    const settings=db.prepare('SELECT name,checksum FROM schema_migrations WHERE version=4').get() as {name:string;checksum:string}|undefined;
    if(settings?.name!=='agent_settings'||settings.checksum!==SETTINGS_CHECKSUM)throw Error('Migrazione impostazioni agenti non riconosciuta');
    if((db.pragma('user_version',{simple:true}) as number)===4) {
      if(version>=4||rows(db).length) {
        const bytes=db.serialize(),parent=path.join(dataDir,'configuration-backups');privateDirectory(parent);
        const backup=path.join(parent,'office-bindings-v4-'+createHash('sha256').update(bytes).digest('hex').slice(0,24));
        privateDirectory(backup);recoveryCopy(path.join(backup,'configuration-before.sqlite3'),bytes);
      }
      migrateOfficeBindings(db);
    }
    const binding=db.prepare('SELECT name,checksum FROM schema_migrations WHERE version=5').get() as {name:string;checksum:string}|undefined;
    if(binding?.name!=='office_bindings'||binding.checksum!==BINDINGS_CHECKSUM)throw Error('Migrazione collegamenti uffici non riconosciuta');
    assertOfficeBindings(db);
    if((db.pragma('user_version',{simple:true}) as number)===5) {
      if(version>=5||rows(db).length) {
        const bytes=db.serialize(),parent=path.join(dataDir,'configuration-backups');privateDirectory(parent);
        const backup=path.join(parent,'agent-containers-v5-'+createHash('sha256').update(bytes).digest('hex').slice(0,24));
        privateDirectory(backup);recoveryCopy(path.join(backup,'configuration-before.sqlite3'),bytes);
      }
      db.transaction(()=>{
        db.exec(CONTAINERS_MIGRATION);initializeAgentContainers(db,dataDir);
        db.prepare('INSERT INTO schema_migrations(version,name,checksum) VALUES(6,?,?)').run('agent_containers',CONTAINERS_CHECKSUM);
        db.pragma('user_version=6');
      }).immediate();
    }
    const containers=db.prepare('SELECT name,checksum FROM schema_migrations WHERE version=6').get() as {name:string;checksum:string}|undefined;
    if(containers?.name!=='agent_containers'||containers.checksum!==CONTAINERS_CHECKSUM)throw Error('Migrazione profili runtime non riconosciuta');
    if((db.pragma('user_version',{simple:true}) as number)===6) {
      if(version>=6||rows(db).length) {
        const bytes=db.serialize(),parent=path.join(dataDir,'configuration-backups');privateDirectory(parent);
        const backup=path.join(parent,'agent-forgejo-bindings-v6-'+createHash('sha256').update(bytes).digest('hex').slice(0,24));
        privateDirectory(backup);recoveryCopy(path.join(backup,'configuration-before.sqlite3'),bytes);
      }
      db.transaction(()=>{
        db.exec(FORGE_BINDINGS_MIGRATION);initializeForgeBindings(db,dataDir);
        db.prepare('INSERT INTO schema_migrations(version,name,checksum) VALUES(7,?,?)').run('agent_forgejo_bindings',FORGE_BINDINGS_CHECKSUM);
        db.pragma('user_version=7');
      }).immediate();
    }
    const forge=db.prepare('SELECT name,checksum FROM schema_migrations WHERE version=7').get() as {name:string;checksum:string}|undefined;
    if(forge?.name!=='agent_forgejo_bindings'||forge.checksum!==FORGE_BINDINGS_CHECKSUM)throw Error('Migrazione collegamenti Forgejo non riconosciuta');
    recoverForgeWrites(db);
    retireLegacy(dataDir);
    retireOfficePlans(db,dataDir);
    return db;
  } catch (error) { db.close(); throw error; }
}

/** Short-lived connections keep configuration work separate from agent sessions and test lifetimes. */
export class FloorRegistry {
  private snapshot: string | undefined;
  constructor(private dataDir: string) {}

  read(): FloorDef[] {
    const db = openConfiguration(this.dataDir);
    try {
      const saved = rows(db);
      this.snapshot = JSON.stringify(saved);
      const defs = saved.map(definition); validate(defs); return defs;
    } finally { db.close(); }
  }

  /** Append one prepared import without revising any pre-existing office or binding. */
  attachImport(def: FloorDef) {
    const db=openConfiguration(this.dataDir);
    try {
      let snapshot='';
      db.transaction(()=>{
        const current=rows(db);if(JSON.stringify(current)!==this.snapshot) throw Error('Registro uffici cambiato');
        validate([...current.map(definition),def]);
        const position=current.length?Math.max(...current.map(r=>r.position))+1:0;
        db.prepare('INSERT INTO offices(id,name,palette,position,added_by,added_at,revision) VALUES(?,?,?,?,?,?,1)').run(def.id,def.name,def.palette,position,def.addedBy,def.addedAt);
        writeOfficeBinding(db,{office_id:def.id,workspace:def.dir,repository:def.repo??null,forgejo_id:def.forgejoId??null});
        initializeOfficePlans(db,this.dataDir);initializeAgents(db,this.dataDir);
        const wanted=JSON.parse(readFileSync(path.join(def.dir,'.agent-office','workers.json'),'utf8')) as {id:string;name:string}[];
        for(const agent of wanted) if((db.prepare('SELECT name FROM agents WHERE id=? AND office_id=?').get(agent.id,def.id) as {name:string}|undefined)?.name!==agent.name)
          throw Error('Nomi agenti occupati dopo l’anteprima');
        const only=new Set([def.id]);
        initializeAgentSettings(db,this.dataDir,only);initializeAgentContainers(db,this.dataDir,only);initializeForgeBindings(db,this.dataDir,only);
        snapshot=JSON.stringify(rows(db));
      }).immediate();
      this.snapshot=snapshot;
      try {retireOfficePlans(db,this.dataDir);}catch {console.error('agent-office: ritiro planimetria importata da completare');}
    } finally {db.close();}
  }

  /** Discard an unopened import after its journal has verified the complete expected configuration.
   * Ordinary removal still exports recoverable detached state; this path must not rewrite owned files. */
  discardImport(def: FloorDef, expected: string) {
    const db=openConfiguration(this.dataDir);
    try {
      let snapshot='';
      db.transaction(()=>{
        const current=rows(db), row=current.find(r=>r.id===def.id);
        if(JSON.stringify(current)!==this.snapshot || !row || !isDeepStrictEqual(definition(row),def)) throw Error('Piano importato cambiato');
        if(officeImportRows(db,def.id)!==expected) throw Error('Configurazione importata cambiata durante il recupero');
        for(const table of ['agent_forgejo_bindings','agent_containers','agent_settings'])
          db.prepare(`DELETE FROM ${table} WHERE agent_id IN (SELECT id FROM agents WHERE office_id=?)`).run(def.id);
        for(const table of ['agents','office_desks','office_bindings']) db.prepare(`DELETE FROM ${table} WHERE office_id=?`).run(def.id);
        db.prepare('DELETE FROM offices WHERE id=?').run(def.id);
        snapshot=JSON.stringify(rows(db));
      }).immediate();
      this.snapshot=snapshot;
    } finally {db.close();}
  }

  write(defs: FloorDef[]) {
    validate(defs);
    if (this.snapshot === undefined) throw Error('Leggere il registro prima di modificarlo');
    const db = openConfiguration(this.dataDir);
    try {
      let snapshot = '';
      db.transaction(() => {
        const current = rows(db);
        if (JSON.stringify(current) !== this.snapshot) throw Error('Il registro uffici e cambiato: aggiornare prima di salvare');
        // Free unique slots before reordering or replacing a workspace. No long external operation runs here.
        const ids = new Set(defs.map(d => d.id));
        for (const r of current) if (!ids.has(r.id)) {
          exportDetachedAgents(db,this.dataDir,r);
          exportDetachedPlan(db,this.dataDir,r);
          db.prepare('DELETE FROM office_desks WHERE office_id=?').run(r.id);
          db.prepare('DELETE FROM office_bindings WHERE office_id=?').run(r.id);
          db.prepare('DELETE FROM offices WHERE id=?').run(r.id);
        }
        db.prepare('UPDATE offices SET position=position+?').run(MAX_FLOORS*2);
        const previous = new Map(current.map(r => [r.id,r]));
        defs.forEach((d,i) => {
          db.prepare(`INSERT INTO offices(id,name,palette,position,added_by,added_at,revision) VALUES(?,?,?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name,palette=excluded.palette,position=excluded.position,added_by=excluded.added_by,added_at=excluded.added_at,revision=excluded.revision`)
            .run(d.id,d.name,d.palette,i,d.addedBy,d.addedAt,(previous.get(d.id)?.revision??0)+1);
          writeOfficeBinding(db,{office_id:d.id,workspace:d.dir,repository:d.repo??null,forgejo_id:d.forgejoId??null});
        });
        initializeOfficePlans(db,this.dataDir);
        initializeAgents(db,this.dataDir);
        initializeAgentSettings(db,this.dataDir,new Set(defs.filter(d=>!previous.has(d.id)).map(d=>d.id)));
        initializeAgentContainers(db,this.dataDir,new Set(defs.filter(d=>!previous.has(d.id)).map(d=>d.id)));
        initializeForgeBindings(db,this.dataDir,new Set(defs.filter(d=>!previous.has(d.id)).map(d=>d.id)));
        snapshot = JSON.stringify(rows(db));
      }).immediate();
      this.snapshot = snapshot;
      // Commit already succeeded: report a cleanup problem without leaving Building's memory stale.
      try { retireOfficePlans(db,this.dataDir); }
      catch (error) { console.error('agent-office: ritiro planimetria JSON da completare:',(error as Error).message); }
    } finally { db.close(); }
  }
}

/** A floor's layout is addressed by its stable office ID, independently of its current workspace. */
export class OfficePlanRegistry {
  private snapshot: string | undefined;
  constructor(private dataDir: string,private officeId: string) {}
  read(): FloorPlan {
    const db=openConfiguration(this.dataDir);
    try { const state=readOfficePlan(db,this.officeId);this.snapshot=state.snapshot;return state.plan; }
    finally { db.close(); }
  }
  write(plan: FloorPlan) {
    if (this.snapshot===undefined) throw Error('Leggere la planimetria prima di modificarla');
    const db=openConfiguration(this.dataDir);
    try {
      const snapshot=db.transaction(() => {
        if (readOfficePlan(db,this.officeId).snapshot!==this.snapshot) throw Error('La planimetria e cambiata: aggiornare prima di salvare');
        writeOfficePlan(db,this.officeId,plan);
        return readOfficePlan(db,this.officeId).snapshot;
      }).immediate();
      this.snapshot=snapshot;
    } finally { db.close(); }
  }
}
