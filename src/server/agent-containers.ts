import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const CONTAINERS_MIGRATION = `CREATE TABLE agent_containers (
 agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
 runtime TEXT NOT NULL CHECK(runtime IN ('host','docker')),
 template_ref TEXT,
 shared_login INTEGER NOT NULL CHECK(shared_login IN (0,1)),
 paused INTEGER NOT NULL CHECK(paused IN (0,1)),
 revision INTEGER NOT NULL CHECK(revision>0),
 CHECK((runtime='host' AND template_ref IS NULL AND shared_login=0 AND paused=0)
    OR (runtime='docker' AND template_ref IS 'codex'))
) STRICT;`;
export const CONTAINERS_CHECKSUM=createHash('sha256').update(CONTAINERS_MIGRATION).digest('hex');
export const CONTAINER_FIELDS=['runtime','sharedCodexLogin','paused'] as const;
type Snapshot=Record<string,unknown>&{id:string};
export interface AgentContainer {agent_id:string;runtime:'host'|'docker';template_ref:'codex'|null;shared_login:0|1;paused:0|1;revision:number}
/** A logical recipe; physical IDs, mounts, image selection and credentials retain their existing owners. */
export function agentContainer(w:Snapshot):AgentContainer {
 if(w.runtime!=null&&w.runtime!=='docker')throw Error('Profilo runtime non valido');
 for(const field of ['sharedCodexLogin','paused'])if(w[field]!=null&&typeof w[field]!=='boolean')throw Error('Profilo runtime non valido');
 const docker=w.runtime==='docker';
 if(docker&&((w.provider!=null&&w.provider!=='codex')||w.kind!=='agent'||!/^[a-f0-9]{12}$/.test(w.id)))throw Error('Profilo Codex Docker non valido');
 if(!docker&&(w.sharedCodexLogin===true||w.paused===true))throw Error('Opzioni Docker senza runtime Docker');
 return{agent_id:w.id,runtime:docker?'docker':'host',template_ref:docker?'codex':null,shared_login:w.sharedCodexLogin===true?1:0,paused:w.paused===true?1:0,revision:1};
}
export function readAgentContainers(db:Database.Database,officeId:string):AgentContainer[] {
 return db.prepare('SELECT c.* FROM agent_containers c JOIN agents a ON a.id=c.agent_id WHERE a.office_id=? ORDER BY a.position').all(officeId) as AgentContainer[];
}
export function writeAgentContainer(db:Database.Database,r:AgentContainer) {
 db.prepare(`INSERT INTO agent_containers VALUES(@agent_id,@runtime,@template_ref,@shared_login,@paused,@revision)
 ON CONFLICT(agent_id) DO UPDATE SET runtime=excluded.runtime,template_ref=excluded.template_ref,shared_login=excluded.shared_login,paused=excluded.paused,revision=excluded.revision`).run(r);
}
export function sameAgentContainer(a:AgentContainer|undefined,b:AgentContainer):boolean {
 return !!a&&isDeepStrictEqual({...a,revision:1},{...b,revision:1});
}
export function hydrateAgentContainers(rows:AgentContainer[],saved:Snapshot[]):Snapshot[] {
 const byId=new Map(rows.map(r=>[r.agent_id,r]));
 if(rows.length!==saved.length||saved.some(w=>!byId.has(w.id)))throw Error('Profili runtime incompleti');
 return saved.map(w=>{
  const r=byId.get(w.id)!,out={...w};if(![0,1].includes(r.shared_login)||![0,1].includes(r.paused))throw Error('Profilo runtime non valido');for(const key of CONTAINER_FIELDS)delete out[key];
  if(r.runtime==='docker') {
   if(r.template_ref!=='codex')throw Error('Template runtime sconosciuto');
   out.runtime='docker';out.paused=r.paused===1;if(r.shared_login===1)out.sharedCodexLogin=true;
  }else if(r.runtime!=='host'||r.template_ref!==null||r.shared_login!==0||r.paused!==0)throw Error('Profilo runtime non valido');
  agentContainer(out);return out;
 });
}
