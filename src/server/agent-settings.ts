import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { sanitizeAgentAppearance } from '../shared/agent-appearance.js';
import { isAgentProvider, savedEffort, savedModel } from '../shared/providers.js';

export const SETTINGS_MIGRATION = `CREATE TABLE agent_settings (
 agent_id TEXT PRIMARY KEY NOT NULL REFERENCES agents(id) ON DELETE RESTRICT,
 provider TEXT CHECK(provider IS NULL OR length(provider) BETWEEN 1 AND 100),
 model TEXT CHECK(model IS NULL OR length(model) BETWEEN 1 AND 256),
 effort TEXT CHECK(effort IS NULL OR effort IN ('low','medium','high','xhigh','max')),
 prompt TEXT CHECK(prompt IS NULL OR length(prompt)<=20000),
 color TEXT CHECK(color IS NULL OR (length(color)=7 AND substr(color,1,1)='#' AND substr(color,2) NOT GLOB '*[^0-9a-fA-F]*')),
 appearance_json TEXT CHECK(appearance_json IS NULL OR (json_valid(appearance_json) AND json_type(appearance_json)='object')),
 revision INTEGER NOT NULL CHECK(revision>0)
) STRICT;`;
export const SETTINGS_CHECKSUM=createHash('sha256').update(SETTINGS_MIGRATION).digest('hex');
export const AGENT_SETTING_FIELDS=['provider','model','effort','prompt','color','appearance'] as const;
type Snapshot=Record<string,unknown>&{id:string};
export interface AgentSettings {
 agent_id:string;provider:string|null;model:string|null;effort:string|null;prompt:string|null;color:string|null;appearance_json:string|null;revision:number;
}
/** Use the existing provider/avatar contracts; malformed saved values must not silently disappear. */
export function agentSettings(w:Snapshot):AgentSettings {
 const provider=w.provider??null,model=w.model??null,effort=w.effort??null,prompt=w.prompt??null,color=w.color??null;
 const appearance=w.appearance==null?undefined:sanitizeAgentAppearance(w.appearance);
 if((provider!==null&&!isAgentProvider(provider)) || (model!==null&&savedModel(provider,model)!==model)
  || (effort!==null&&savedEffort(provider,effort)!==effort) || (prompt!==null&&(typeof prompt!=='string'||prompt.length>20000))
  || (color!==null&&(typeof color!=='string'||!/^#[0-9a-f]{6}$/i.test(color))) || (w.appearance!=null&&!appearance))
  throw Error('Impostazioni agente non valide');
 return {agent_id:w.id,provider:provider as string|null,model:model as string|null,effort:effort as string|null,prompt:prompt as string|null,
  color:color as string|null,appearance_json:appearance?JSON.stringify(appearance):null,revision:1};
}
export function readAgentSettings(db:Database.Database,officeId:string):AgentSettings[] {
 return db.prepare('SELECT s.* FROM agent_settings s JOIN agents a ON a.id=s.agent_id WHERE a.office_id=? ORDER BY a.position').all(officeId) as AgentSettings[];
}
export function writeAgentSettings(db:Database.Database,row:AgentSettings) {
 db.prepare(`INSERT INTO agent_settings VALUES(@agent_id,@provider,@model,@effort,@prompt,@color,@appearance_json,@revision)
 ON CONFLICT(agent_id) DO UPDATE SET provider=excluded.provider,model=excluded.model,effort=excluded.effort,prompt=excluded.prompt,
 color=excluded.color,appearance_json=excluded.appearance_json,revision=excluded.revision`).run(row);
}
export function sameAgentSettings(a:AgentSettings|undefined,b:AgentSettings):boolean {
 return !!a && isDeepStrictEqual({...a,revision:1},{...b,revision:1});
}
export function hydrateAgentSettings(rows:AgentSettings[],saved:Snapshot[]):Snapshot[] {
 const byId=new Map(rows.map(r=>[r.agent_id,r]));
 if(rows.length!==saved.length||saved.some(w=>!byId.has(w.id)))throw Error('Impostazioni agenti non coerenti con il registro SQL');
 return saved.map(w=>{
  const r=byId.get(w.id)!,out={...w};
  for(const key of AGENT_SETTING_FIELDS)delete out[key];
  for(const key of ['provider','model','effort','prompt','color'] as const)if(r[key]!==null)out[key]=r[key];
  if(r.appearance_json!==null)out.appearance=JSON.parse(r.appearance_json);
  // Validate persisted SQL data as strictly as incoming writes.
  agentSettings(out);return out;
 });
}
