import type Database from 'better-sqlite3';

/** Restore the old parent shape to keep the schema1/2/3/4 fixture matrices independent of schema5. */
export function legacyOfficeColumns(db:Database.Database) {
 if((db.pragma('user_version',{simple:true}) as number)<5)return;
 const foreignKeys=db.pragma('foreign_keys',{simple:true});db.pragma('foreign_keys=OFF');
 try{db.transaction(()=>{
  db.exec(`CREATE TABLE offices_fixture (
   id TEXT PRIMARY KEY NOT NULL,name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),workspace TEXT NOT NULL UNIQUE,
   repository TEXT,forgejo_id INTEGER,palette INTEGER NOT NULL CHECK(palette>=0),position INTEGER NOT NULL UNIQUE CHECK(position>=0),
   added_by TEXT NOT NULL,added_at REAL NOT NULL CHECK(added_at>=0),revision INTEGER NOT NULL CHECK(revision>0),
   wing INTEGER NOT NULL DEFAULT 0 CHECK(wing BETWEEN 0 AND 2),plan_revision INTEGER NOT NULL DEFAULT 0 CHECK(plan_revision>=0),
   agents_revision INTEGER NOT NULL DEFAULT 0 CHECK(agents_revision>=0)) STRICT;
   INSERT INTO offices_fixture SELECT o.id,o.name,b.workspace,b.repository,b.forgejo_id,o.palette,o.position,o.added_by,o.added_at,o.revision,o.wing,o.plan_revision,o.agents_revision FROM offices o JOIN office_bindings b ON b.office_id=o.id;
   DROP TABLE office_bindings;DROP TABLE offices;ALTER TABLE offices_fixture RENAME TO offices;
   DELETE FROM schema_migrations WHERE version=5;PRAGMA user_version=4;`);
 }).immediate();}finally{db.pragma('foreign_keys='+Number(foreignKeys));}
}
