import { validSettings } from '../shared/validators.js';
import { settings } from './requests/validator-settings.js';
import type Database from 'better-sqlite3';
import { lstatSync, readFileSync } from 'node:fs';
import type { PortableProfile, PortableAgent } from '../shared/office-package.js';
import { savedEffort, savedModel } from '../shared/providers.js';
import { isPromptId, PROMPT_MAX } from '../shared/prompts.js';
import type { AgentChoice, PromptsState } from '../shared/protocol.js';
import { readImports } from './office-import-journal.js';
import { packageCheck } from './office-package-zip.js';
import { approvedPolicy } from './requests/policy.js';
import type { OfficeBinding } from './requests/contract.js';

function valid(ok:unknown):asserts ok {
  packageCheck(ok,'CONFIG_INVALID','Profilo o policy ufficio non validi');
}
function record(v:unknown):asserts v is Record<string,unknown>{
  valid(v&&typeof v==='object'&&!Array.isArray(v));
}
export function validateProfile(v:unknown, agents:PortableAgent[]):asserts v is PortableProfile {
  record(v);
  if(Object.hasOwn(v,'instance')){
    const i=v.instance;record(i);record(i.templates);
    valid(Object.keys(i).sort().join(' ')==='effort model templates');
    valid(i.model===null||(typeof i.model==='string'&&savedModel('codex',i.model)===i.model));
    valid(i.effort===null||(typeof i.effort==='string'&&savedEffort('codex',i.effort)===i.effort));
    for(const [id,t] of Object.entries(i.templates))valid(isPromptId(id)&&typeof t==='string'&&t.length<=PROMPT_MAX);
  }
  if(Object.hasOwn(v,'validators'))valid(validSettings(v.validators));
  valid(Object.keys(v).filter(k=>k!=='instance'&&k!=='validators').sort().join(' ')==='contract mode policy publication repository roles runtime sharedLogin');
  valid(v.runtime==='codex-docker'&&v.contract===1&&v.repository==='manual');
  const keys=new Map(agents.map(a=>[a.key,a]));
  record(v.roles);record(v.sharedLogin);
  valid(Object.keys(v.sharedLogin).length===agents.length);
  for(const [key,value] of Object.entries(v.sharedLogin))valid(keys.has(key)&&typeof value==='boolean');
  for(const [key,role] of Object.entries(v.roles)){
    valid(keys.has(key)&&typeof role==='string'&&['chief','writer','analyst','editor'].includes(role));
    valid((role==='chief')===(keys.get(key)?.role==='chief'));
  }
  if(v.mode==='unmanaged'){valid(v.policy===null&&v.publication==='none'&&!Object.keys(v.roles).length);return;}
  valid(v.mode==='controlled'||v.mode==='read-only');
  record(v.policy);
  valid(!Object.hasOwn(v.policy,'approved')&&v.publication===v.policy.publication);
  const doc=v.policy.documentation;
  if(doc!==undefined){record(doc);valid(!Object.hasOwn(doc,'target'));}
  // Use the runtime validator with an inert destination. No approval or binding is imported.
  try{
    approvedPolicy({provider:'forgejo',repositoryId:1,policy:{...v.policy,approved:true,
      ...(doc?{documentation:{...doc,target:'unbound'}}:{})}} as OfficeBinding);
  }catch{valid(false);}
}
function json(file:string){
  const s=lstatSync(file);
  valid(s.isFile()&&!s.isSymbolicLink()&&s.size<=262144);
  return JSON.parse(readFileSync(file,'utf8'));
}
/** Map real worker IDs onto archive-local keys, never copy a configuration object. */
export function portableProfile(db:Database.Database,dataDir:string,id:string,agents:PortableAgent[],defaults:AgentChoice,custom?:PromptsState['custom']){
  const rows=db.prepare(`SELECT a.id,c.shared_login FROM agents a JOIN agent_containers c ON a.id=c.agent_id
    WHERE a.office_id=? AND a.tenure='permanent' AND a.kind='agent' ORDER BY a.position,a.id`).all(id) as {id:string;shared_login:number}[];
  valid(rows.length===agents.length);
  const map=new Map(rows.map((r,i)=>[r.id,agents[i].key]));
  const profile:PortableProfile={runtime:'codex-docker',contract:1,mode:'unmanaged',publication:'none',repository:'manual',
    roles:{},sharedLogin:Object.fromEntries(rows.map((r,i)=>[agents[i].key,!!r.shared_login])),policy:null};
  if(custom){
    const codex=defaults.provider==='codex'?defaults:undefined;
    profile.instance={model:codex?.model??null,effort:codex?.effort??null,
      templates:Object.fromEntries(Object.entries(custom).flatMap(([key,value])=>value?[[key,value.text]]:[]))};
  }
  const source=process.env.AGENT_OFFICE_REQUESTS_CONFIG;
  const cfg=source?json(source):undefined;
  const binding:OfficeBinding|undefined=cfg?.offices.find((o:OfficeBinding)=>o.id===id);
  if(binding){
    approvedPolicy(binding);
    const {approved,documentation,...policy}=binding.policy;
    profile.policy=policy;
    if(documentation){
      const {target,...rules}=documentation;
      profile.policy.documentation=rules;
    }
    profile.mode=cfg.mode;
    profile.publication=policy.publication;
    if(cfg.mode==='controlled'){
      for(const entry of json(cfg.executionFile)){
        const key=map.get(entry.id);
        if(entry.office===id&&key)profile.roles[key]=entry.role;
      }
    }
  }else if(id.startsWith('import-')){
    const j=readImports(dataDir).find(j=>j.floor.id===id&&j.state==='completed');
    const saved=j?.definition.profile;
    if(j&&saved){
      if(saved.validators)profile.validators=saved.validators;
      if(saved.instance)profile.instance=saved.instance;
      profile.mode=saved.mode;profile.publication=saved.publication;profile.policy=saved.policy;
      j.workerIds.forEach((worker,i)=>{
        const key=map.get(worker),role=saved.roles[j.definition.agents[i].key];
        if(key&&role)profile.roles[key]=role;
      });
    }
  }
  const configured=settings(dataDir,id);
  if(configured)profile.validators=configured;
  validateProfile(profile,agents);
  return profile;
}
