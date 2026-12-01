import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import path from 'node:path';
import { normalizeRepo } from '../shared/floors.js';

export const BINDINGS_MIGRATION = `CREATE TABLE office_bindings (
 office_id TEXT PRIMARY KEY NOT NULL REFERENCES offices(id) ON DELETE RESTRICT,
 workspace TEXT NOT NULL UNIQUE,
 repository TEXT,
 forgejo_id INTEGER CHECK(forgejo_id IS NULL OR forgejo_id>=0),
 revision INTEGER NOT NULL CHECK(revision>0)
) STRICT;
INSERT INTO office_bindings SELECT id,workspace,repository,forgejo_id,1 FROM offices;
CREATE TABLE offices_next (
 id TEXT PRIMARY KEY NOT NULL,
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
 palette INTEGER NOT NULL CHECK(palette>=0),
 position INTEGER NOT NULL UNIQUE CHECK(position>=0),
 added_by TEXT NOT NULL,
 added_at REAL NOT NULL CHECK(added_at>=0),
 revision INTEGER NOT NULL CHECK(revision>0),
 wing INTEGER NOT NULL DEFAULT 0 CHECK(wing BETWEEN 0 AND 2),
 plan_revision INTEGER NOT NULL DEFAULT 0 CHECK(plan_revision>=0),
 agents_revision INTEGER NOT NULL DEFAULT 0 CHECK(agents_revision>=0)
) STRICT;
INSERT INTO offices_next SELECT id,name,palette,position,added_by,added_at,revision,wing,plan_revision,agents_revision FROM offices;
DROP TABLE offices;
ALTER TABLE offices_next RENAME TO offices;`;
export const BINDINGS_CHECKSUM=createHash('sha256').update(BINDINGS_MIGRATION).digest('hex');

/** Old migration steps read their original shape; ordinary schema5 readers always join the binding. */
export function officeSource(db:Database.Database):string {
 return (db.pragma('user_version',{simple:true}) as number)>=5
  ? '(SELECT o.*,b.workspace,b.repository,b.forgejo_id,b.revision binding_revision FROM offices o JOIN office_bindings b ON b.office_id=o.id)'
  : 'offices';
}
interface Binding {office_id:string;workspace:string;repository:string|null;forgejo_id:number|null}
function validate(b:Binding) {
 if(!path.isAbsolute(b.workspace) || (b.repository!==null&&b.repository!==''&&normalizeRepo(b.repository)!==b.repository)
  || (b.forgejo_id!==null&&(!Number.isSafeInteger(b.forgejo_id)||b.forgejo_id<0)))throw Error('Collegamento ufficio non valido');
}
export function assertOfficeBindings(db:Database.Database) {
 if(db.prepare('SELECT o.id FROM offices o LEFT JOIN office_bindings b ON b.office_id=o.id WHERE b.office_id IS NULL').get())throw Error('Collegamenti uffici incompleti');
 if(db.prepare('SELECT b.office_id FROM office_bindings b LEFT JOIN offices o ON o.id=b.office_id WHERE o.id IS NULL').get())throw Error('Collegamento ufficio orfano');
 for(const b of db.prepare('SELECT * FROM office_bindings').all() as Binding[])validate(b);
}
export function writeOfficeBinding(db:Database.Database,b:Binding) {
 validate(b);
 db.prepare(`INSERT INTO office_bindings(office_id,workspace,repository,forgejo_id,revision) VALUES(@office_id,@workspace,@repository,@forgejo_id,1)
 ON CONFLICT(office_id) DO UPDATE SET workspace=excluded.workspace,repository=excluded.repository,forgejo_id=excluded.forgejo_id,revision=office_bindings.revision+1
 WHERE office_bindings.workspace IS NOT excluded.workspace OR office_bindings.repository IS NOT excluded.repository OR office_bindings.forgejo_id IS NOT excluded.forgejo_id`).run(b);
}
/** Rebuild the parent under one write lock, with FK enforcement restored on every exit. */
export function migrateOfficeBindings(db:Database.Database) {
 if(db.inTransaction)throw Error('Migrazione collegamenti richiede una connessione libera');
 if(db.prepare("SELECT name FROM sqlite_schema WHERE tbl_name='offices' AND type IN ('trigger','index') AND sql IS NOT NULL").get())throw Error('Elementi SQL personalizzati: migrazione collegamenti interrotta');
 db.pragma('foreign_keys=OFF');
 try {
  db.transaction(()=>{
   const before=db.prepare('SELECT * FROM offices ORDER BY position').all();
   db.exec(BINDINGS_MIGRATION);
   const after=db.prepare('SELECT o.*,b.workspace,b.repository,b.forgejo_id FROM offices o JOIN office_bindings b ON b.office_id=o.id ORDER BY position').all();
   if(!isDeepStrictEqual(before,after)||(db.pragma('foreign_key_check') as unknown[]).length)throw Error('Confronto collegamenti migrati non riuscito');
   assertOfficeBindings(db);
   db.prepare('INSERT INTO schema_migrations(version,name,checksum) VALUES(5,?,?)').run('office_bindings',BINDINGS_CHECKSUM);
   db.pragma('user_version=5');
  }).immediate();
 }finally{db.pragma('foreign_keys=ON');}
}
