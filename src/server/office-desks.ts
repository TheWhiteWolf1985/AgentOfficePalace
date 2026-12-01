import { officeSource } from './office-bindings.js';
import type Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { cleanPlan, type FloorPlan } from '../shared/floorplan.js';
import { DESK_BY_ID, deskBuilt } from '../shared/layout.js';
import { privateDirectory, recoveryCopy, retireVerified } from './configuration-files.js';

export const DESKS_MIGRATION = `ALTER TABLE offices ADD COLUMN wing INTEGER NOT NULL DEFAULT 0 CHECK(wing BETWEEN 0 AND 2);
ALTER TABLE offices ADD COLUMN plan_revision INTEGER NOT NULL DEFAULT 0 CHECK(plan_revision >= 0);
CREATE TABLE office_desks (
  office_id TEXT NOT NULL REFERENCES offices(id) ON DELETE RESTRICT,
  desk_id TEXT NOT NULL,
  built INTEGER NOT NULL CHECK(built IN (0,1)),
  label_text TEXT,
  label_color TEXT,
  label_by TEXT,
  label_at REAL,
  PRIMARY KEY(office_id,desk_id),
  CHECK((label_text IS NULL AND label_color IS NULL AND label_by IS NULL AND label_at IS NULL)
    OR (label_text IS NOT NULL AND length(label_text)>0 AND label_color IS NOT NULL AND label_by IS NOT NULL AND label_at IS NOT NULL))
) STRICT;`;
export const DESKS_CHECKSUM = createHash('sha256').update(DESKS_MIGRATION).digest('hex');
interface Office { id: string; workspace: string }
interface Desk { desk_id: string; built: number; label_text: string|null; label_color: string|null; label_by: string|null; label_at: number|null }
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex').slice(0,24);
const fileOf = (office: Office) => path.join(office.workspace,'.agent-office','floorplan.json');
function backupFile(dataDir: string, id: string, bytes: Buffer) {
  return path.join(dataDir,'configuration-backups','office-desks',id,sha(bytes),'floorplan.json');
}
function preserve(dataDir: string, id: string, bytes: Buffer) {
  const file=backupFile(dataDir,id,bytes);
  for (const dir of [path.join(dataDir,'configuration-backups'),path.join(dataDir,'configuration-backups','office-desks'),
    path.join(dataDir,'configuration-backups','office-desks',id),path.dirname(file)]) privateDirectory(dir);
  recoveryCopy(file,bytes);
}
function validate(plan: FloorPlan) {
  if (!isDeepStrictEqual(plan,cleanPlan(plan)) || Object.values(plan.labels).some(l => !Number.isFinite(l.at)))
    throw Error('Planimetria ufficio non valida');
}
function loadLegacy(office: Office): {plan: FloorPlan; bytes?: Buffer} {
  if (!/^[a-z0-9-]{1,40}$/.test(office.id) || !path.isAbsolute(office.workspace)) throw Error('Identita o workspace ufficio non validi');
  const file=fileOf(office);
  if (!existsSync(file)) return {plan:cleanPlan(undefined)};
  if (lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile()) throw Error('Planimetria JSON non valida');
  const bytes=readFileSync(file), raw: unknown=JSON.parse(bytes.toString('utf8'));
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Planimetria JSON non valida');
  const plan=cleanPlan(raw);validate(plan);
  return {plan,bytes};
}
function deskRows(db: Database.Database,id: string) {
  return db.prepare('SELECT desk_id,built,label_text,label_color,label_by,label_at FROM office_desks WHERE office_id=? ORDER BY desk_id').all(id) as Desk[];
}
export function readOfficePlan(db: Database.Database,id: string): {plan: FloorPlan; snapshot: string} {
  const office=db.prepare('SELECT wing,plan_revision FROM offices WHERE id=?').get(id) as {wing:number;plan_revision:number}|undefined;
  if (!office || office.plan_revision<1) throw Error('Planimetria ufficio non inizializzata');
  const desks=deskRows(db,id);
  if (desks.length!==DESK_BY_ID.size || desks.some(d => !DESK_BY_ID.has(d.desk_id) || d.built!==Number(deskBuilt(DESK_BY_ID.get(d.desk_id)!,office.wing))))
    throw Error('Censimento postazioni non coerente con il piano');
  const plan: FloorPlan={wing:office.wing,labels:{}};
  for (const d of desks) if (d.label_text!==null) plan.labels[d.desk_id]={text:d.label_text,color:d.label_color!,by:d.label_by!,at:d.label_at!};
  validate(plan);
  return {plan,snapshot:JSON.stringify({office,desks})};
}
export function writeOfficePlan(db: Database.Database,id: string,plan: FloorPlan) {
  validate(plan);
  const save=db.prepare(`INSERT INTO office_desks VALUES(?,?,?,?,?,?,?) ON CONFLICT(office_id,desk_id) DO UPDATE SET
    built=excluded.built,label_text=excluded.label_text,label_color=excluded.label_color,label_by=excluded.label_by,label_at=excluded.label_at`);
  for (const desk of DESK_BY_ID.values()) {
    const label=plan.labels[desk.id];
    save.run(id,desk.id,Number(deskBuilt(desk,plan.wing)),label?.text??null,label?.color??null,label?.by??null,label?.at??null);
  }
  db.prepare('UPDATE offices SET wing=?,plan_revision=plan_revision+1 WHERE id=?').run(plan.wing,id);
}
export function initializeOfficePlans(db: Database.Database,dataDir: string) {
  const offices=db.prepare(`SELECT id,workspace FROM ${officeSource(db)} WHERE plan_revision=0`).all() as Office[];
  const prepared=offices.map(office => ({office,...loadLegacy(office)}));
  for (const {office,bytes} of prepared) if (bytes) preserve(dataDir,office.id,bytes);
  for (const {office,plan,bytes} of prepared) {
    if (bytes && !readFileSync(fileOf(office)).equals(bytes)) throw Error('Planimetria cambiata durante la migrazione');
    writeOfficePlan(db,office.id,plan);
    if (!isDeepStrictEqual(readOfficePlan(db,office.id).plan,plan)) throw Error('Confronto planimetria migrata non riuscito');
  }
}
export function retireOfficePlans(db: Database.Database,dataDir: string) {
  for (const office of db.prepare(`SELECT id,workspace FROM ${officeSource(db)}`).all() as Office[]) {
    const file=fileOf(office);
    if (existsSync(file)) retireVerified(file,backupFile(dataDir,office.id,readFileSync(file)));
  }
}
/** A detached checkout retains its latest layout, as it did before central configuration. */
export function exportDetachedPlan(db: Database.Database,dataDir: string,office: Office) {
  const dir=path.dirname(fileOf(office));
  const bytes=Buffer.from(JSON.stringify(readOfficePlan(db,office.id).plan,null,2)+'\n'), file=fileOf(office);
  preserve(dataDir,office.id,bytes);
  if (!existsSync(dir)) return;
  if (existsSync(file)) retireVerified(file,backupFile(dataDir,office.id,readFileSync(file)));
  const temp=file+'.'+randomUUID()+'.tmp';
  try { writeFileSync(temp,bytes,{flag:'wx',mode:0o600});renameSync(temp,file); }
  finally { if (existsSync(temp)) unlinkSync(temp); }
}
