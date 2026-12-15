import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { check, LIMITS, type RequestRow } from './contract.js';
import { canonical, fingerprint } from './security.js';

export const OPERATIONAL_SCHEMA = 2;
const schema = [
  'CREATE TABLE meta(version INTEGER NOT NULL, checksum TEXT NOT NULL, instance TEXT NOT NULL) STRICT;',
  'CREATE TABLE requests(id TEXT PRIMARY KEY, office TEXT NOT NULL, requester TEXT NOT NULL, sequence INTEGER NOT NULL, payload TEXT NOT NULL) STRICT;',
  'CREATE TABLE commands(scope TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, request_id TEXT NOT NULL REFERENCES requests(id), created INTEGER NOT NULL, PRIMARY KEY(scope,key)) STRICT;',
  'CREATE TABLE effects(id TEXT PRIMARY KEY, request_id TEXT NOT NULL REFERENCES requests(id), operation TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN (\'prepared\',\'started\',\'done\',\'uncertain\')), payload TEXT NOT NULL) STRICT;',
  'CREATE TABLE events(seq INTEGER PRIMARY KEY, request_id TEXT NOT NULL REFERENCES requests(id), kind TEXT NOT NULL, at INTEGER NOT NULL, payload TEXT NOT NULL) STRICT;',
  'CREATE TABLE tracker_links(binding TEXT NOT NULL, issue_id INTEGER NOT NULL, request_id TEXT NOT NULL UNIQUE REFERENCES requests(id), PRIMARY KEY(binding,issue_id)) STRICT;',
].join('\n');
export interface Effect { id: string; request_id: string; operation: string; state: 'prepared' | 'started' | 'done' | 'uncertain'; payload: string }
export class RequestStore {
  readonly db: Database.Database;
  readonly registering = new Set<string>();
  constructor(file: string, instance: string, readonly = false, private now = Date.now) {
    check(path.isAbsolute(file), 'INVALID_STORE');
    const dir = path.dirname(file);
    if (!readonly) mkdirSync(dir, { recursive: true, mode: 0o700 });
    check(realpathSync(dir) === dir && !lstatSync(dir).isSymbolicLink(), 'INVALID_STORE');
    if (existsSync(file)) check(lstatSync(file).isFile() && !lstatSync(file).isSymbolicLink(), 'INVALID_STORE');
    this.db = new Database(file, { readonly, fileMustExist: readonly, timeout: 5000 });
    try {
      this.db.pragma('foreign_keys=ON');
      const version = this.db.pragma('user_version', { simple: true });
      check(version === 0 || version === 1 || version === OPERATIONAL_SCHEMA, 'OPERATIONAL_SCHEMA_INCOMPATIBLE', 409);
      if (!readonly) { this.db.pragma('journal_mode=WAL'); this.db.pragma('synchronous=FULL'); chmodSync(file,0o600); }
      if (version === 0) {
        check(!readonly && this.db.prepare("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all().length === 0, 'UNRECOGNIZED_STORE');
        this.db.transaction(() => {
          this.db.exec(schema);
          this.db.prepare('INSERT INTO meta VALUES(?,?,?)').run(OPERATIONAL_SCHEMA,fingerprint(schema),instance);
          this.db.pragma('user_version='+OPERATIONAL_SCHEMA);
        }).immediate();
      }
      const meta = this.db.prepare('SELECT * FROM meta').all() as {version:number;checksum:string;instance:string}[];
      check(meta.length === 1 && meta[0].version === (version||OPERATIONAL_SCHEMA) && meta[0].checksum === fingerprint(schema) && meta[0].instance === instance, 'STORE_IDENTITY_MISMATCH',409);
      check(this.db.pragma('integrity_check',{simple:true}) === 'ok' && (this.db.pragma('foreign_key_check') as unknown[]).length === 0, 'STORE_CORRUPT',503);
      if(version===1&&!readonly){
        const folder=path.join(dir,'backups');mkdirSync(folder,{recursive:true,mode:0o700});check(realpathSync(folder)===folder&&!lstatSync(folder).isSymbolicLink()&&(process.platform==='win32'||(lstatSync(folder).mode&0o077)===0),'INVALID_BACKUP_DIRECTORY');
        const destination=path.join(folder,'operations-schema1-'+randomUUID()+'.sqlite3');
        this.db.prepare('VACUUM INTO ?').run(destination);chmodSync(destination,0o600);
        this.db.transaction(()=>{this.db.prepare('UPDATE meta SET version=?').run(OPERATIONAL_SCHEMA);this.db.pragma('user_version='+OPERATIONAL_SCHEMA);}).immediate();
      }
    } catch (e) { this.db.close(); throw e; }
  }
  close() { this.db.close(); }
  get(id: string): RequestRow | undefined {
    const row = this.db.prepare('SELECT payload FROM requests WHERE id=?').get(id) as {payload:string}|undefined;
    return row && JSON.parse(row.payload);
  }
  lastEvent(id:string) {
    return this.db.prepare("SELECT kind,at FROM events WHERE request_id=? AND kind NOT IN ('effect-reserved','transfer-buffer-cleanup-pending') ORDER BY seq DESC LIMIT 1").get(id) as {kind:string;at:number}|undefined;
  }
  recent(office:string) {
    return (this.db.prepare("SELECT payload FROM requests WHERE office=? ORDER BY json_extract(payload,'$.issue.state')='closed',rowid DESC LIMIT 50").all(office) as {payload:string}[]).map(r=>JSON.parse(r.payload) as RequestRow);
  }
  list(office:string,after=''):RequestRow[] {
    return (this.db.prepare('SELECT payload FROM requests WHERE office=? AND id>? ORDER BY id LIMIT 51').all(office,after) as {payload:string}[]).map(r=>JSON.parse(r.payload));
  }
  pending(office:string):RequestRow[] {
    return (this.db.prepare("SELECT payload FROM requests WHERE office=? AND EXISTS (SELECT 1 FROM effects WHERE request_id=requests.id AND state!='done') ORDER BY rowid LIMIT 100").all(office) as {payload:string}[]).map(r=>JSON.parse(r.payload));
  }
  openForPhaseLabels(office:string):RequestRow[] {
    return (this.db.prepare("SELECT payload FROM requests WHERE office=? AND json_extract(payload,'$.issue.state')='open' ORDER BY rowid LIMIT 100")
      .all(office) as {payload:string}[]).map(r=>JSON.parse(r.payload));
  }
  delegated(office:string,actor:string,role:string,after=''):RequestRow[] {
    const sql=`SELECT payload FROM requests WHERE office=? AND id>? AND EXISTS (
      SELECT 1 FROM json_each(json_extract(requests.payload,'$.delegates')) d
      WHERE json_extract(d.value,'$.id')=? AND json_extract(d.value,'$.role')=?
      AND json_extract(d.value,'$.revision')=json_extract(requests.payload,'$.revision')
      AND json_extract(d.value,'$.policyHash')=json_extract(requests.payload,'$.policyHash')) ORDER BY id LIMIT 51`;
    return (this.db.prepare(sql).all(office,after,actor,role) as {payload:string}[]).map(r=>JSON.parse(r.payload));
  }
  audit(office:string) {
    const rows=(this.db.prepare('SELECT payload FROM requests WHERE office=? ORDER BY id LIMIT 101').all(office) as {payload:string}[]).map(r=>JSON.parse(r.payload) as RequestRow);
    check(rows.length<=100,'RECOVERY_INVENTORY_LIMIT',409);
    return rows.map(row=>({row,effects:this.effects(row.id)}));
  }
  receive(scope: string, key: string, command: object, row: RequestRow, operation: string) {
    return this.db.transaction(() => {
      const old = this.db.prepare('SELECT * FROM commands WHERE scope=? AND key=?').get(scope,key) as {fingerprint:string;request_id:string;created:number}|undefined;
      const hash = fingerprint(canonical(command));
      if (old) {
        check(old.fingerprint === hash,'IDEMPOTENCY_CONFLICT',409);
        check(this.now()-old.created <= LIMITS.idempotencyMs,'IDEMPOTENCY_EXPIRED',410);
        return { row: this.get(old.request_id)!, replay: true };
      }
      check((this.db.prepare('SELECT count(*) n FROM commands').get() as {n:number}).n < 100_000,'STORE_CAPACITY',503);
      this.db.prepare('INSERT INTO requests VALUES(?,?,?,?,?)').run(row.id,row.office,row.requester,row.sequence,JSON.stringify(row));
      this.db.prepare('INSERT INTO commands VALUES(?,?,?,?,?)').run(scope,key,hash,row.id,this.now());
      this.enqueue(row.id,operation,{ marker: row.id });
      this.event(row.id,'received',{revision:row.revision});
      return { row, replay: false };
    }).immediate();
  }
  update(id: string, sequence: number, kind: string, change: (row: RequestRow) => void): RequestRow {
    return this.db.transaction(() => {
      const row = this.get(id); check(row,'NOT_FOUND',404); check(row.sequence === sequence,'REVISION_CONFLICT',409);
      change(row); row.sequence++;
      const n = this.db.prepare('UPDATE requests SET sequence=?,payload=? WHERE id=? AND sequence=?')
        .run(row.sequence,JSON.stringify(row),id,sequence).changes;
      check(n === 1,'REVISION_CONFLICT',409); this.event(id,kind,{revision:row.revision,sequence:row.sequence});return row;
    }).immediate();
  }
  enqueue(id: string, operation: string, payload: object) {
    const effect = randomUUID();
    this.db.prepare('INSERT INTO effects VALUES(?,?,?,?,?)').run(effect,id,operation,'prepared',JSON.stringify(payload));return effect;
  }
  effects(id: string) { return this.db.prepare('SELECT * FROM effects WHERE request_id=? ORDER BY rowid').all(id) as Effect[]; }
  claimEffect(id:string) { return this.db.prepare("UPDATE effects SET state='started' WHERE id=? AND state='prepared'").run(id).changes===1; }
  /** Skip a durable intent only; this does not authorize or renew any effect. */
  commandRecorded(scope:string,key:string,command:object,id:string){
    const old=this.db.prepare('SELECT * FROM commands WHERE scope=? AND key=?').get(scope,key) as {fingerprint:string;request_id:string;created:number}|undefined;
    if(!old)return false;check(old.fingerprint===fingerprint(canonical(command))&&old.request_id===id,'IDEMPOTENCY_CONFLICT',409);
    return true;
  }
  commandReplay(scope:string,key:string,command:object,id:string){
    if(!this.commandRecorded(scope,key,command,id))return false;
    const old=this.db.prepare('SELECT created FROM commands WHERE scope=? AND key=?').get(scope,key) as {created:number};
    check(this.now()-old.created<=LIMITS.idempotencyMs,'IDEMPOTENCY_EXPIRED',410);return true;
  }
  amend(scope:string,key:string,command:object,id:string,sequence:number,change:(r:RequestRow)=>void,kind='clarification') {
    return this.db.transaction(()=>{
      const old=this.db.prepare('SELECT * FROM commands WHERE scope=? AND key=?').get(scope,key) as {fingerprint:string;request_id:string;created:number}|undefined;
      const hash=fingerprint(canonical(command));
      if(old){check(old.fingerprint===hash&&old.request_id===id,'IDEMPOTENCY_CONFLICT',409);check(this.now()-old.created<=LIMITS.idempotencyMs,'IDEMPOTENCY_EXPIRED',410);return {row:this.get(id)!,replay:true};}
      check((this.db.prepare('SELECT count(*) n FROM commands').get() as {n:number}).n < 100_000,'STORE_CAPACITY',503);
      const row=this.update(id,sequence,kind,change);
      this.db.prepare('INSERT INTO commands VALUES(?,?,?,?,?)').run(scope,key,hash,id,this.now());return {row,replay:false};
    }).immediate();
  }
  reserve(id: string, sequence: number, operation: string, payload: object,expectedAnomaly?:string) {
    return this.db.transaction(()=>{
      const row=this.update(id,sequence,'effect-reserved',r=>{check(!r.anomaly||r.anomaly===expectedAnomaly,'RECONCILIATION_REQUIRED',409);r.execution='uncertain';r.anomaly='EFFECT_IN_PROGRESS';});
      return {row,effect:this.enqueue(id,operation,payload)};
    }).immediate();
  }
  effectState(id: string, state: Effect['state']) { this.db.prepare('UPDATE effects SET state=? WHERE id=?').run(state,id); }
  validationSummary(row:RequestRow) {
    if(!row.changes)return undefined;
    const event=this.db.prepare("SELECT payload,at FROM events WHERE request_id=? AND kind='wiki-validation' AND json_extract(payload,'$.phase')='pr' ORDER BY seq DESC LIMIT 1").get(row.id) as {payload:string;at:number}|undefined;
    if(!event)return undefined;
    const proof=JSON.parse(event.payload);
    if(proof.attempt!==row.attempt||proof.policy!==row.policyHash||!proof.results.every((r:{sha:string;revision:number})=>r.sha===row.changes!.sha&&r.revision===row.revision))return undefined;
    return {sha:row.changes.sha,at:event.at,checks:proof.results.map((r:Record<string,unknown>)=>({id:r.id,version:r.version,status:r.status,errors:r.errors,warnings:r.warnings,required:r.required}))};
  }
  event(id: string, kind: string, payload: object) {
    this.db.prepare('INSERT INTO events(request_id,kind,at,payload) VALUES(?,?,?,?)').run(id,kind,this.now(),JSON.stringify(payload));
  }
  link(id: string, binding: string, issueId: number) {
    const previous=this.db.prepare('SELECT request_id FROM tracker_links WHERE binding=? AND issue_id=?').get(binding,issueId) as {request_id:string}|undefined;
    if(previous){check(previous.request_id===id,'ISSUE_ALREADY_LINKED',409);return;}
    this.db.prepare('INSERT INTO tracker_links VALUES(?,?,?)').run(binding,issueId,id);
  }
  async backup(file: string) { check(!existsSync(file),'BACKUP_EXISTS'); await this.db.backup(file); chmodSync(file,0o600); }
}
