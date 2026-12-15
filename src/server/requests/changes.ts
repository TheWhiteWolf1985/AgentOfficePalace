import { check, fields, type ChangeSet, type ChangedFile, type DocumentationPolicy, type OfficeBinding } from './contract.js';
import { REGISTRY, REGISTRY_LIMIT } from './wiki-metadata.js';
import { canonical, fingerprint } from './security.js';

export const CHANGE_LIMITS=Object.freeze({files:32,fileBytes:1_048_576,totalBytes:4_194_304,chunkBytes:24_576});
export const SOURCE_REGISTRY=REGISTRY;
export const SOURCE_REGISTRY_LIMIT=REGISTRY_LIMIT;
const digest=/^[a-f0-9]{64}$/;
export const gitSha=(value:unknown):value is string=>typeof value==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
export function documentPath(value:unknown,rule=false):asserts value is string {
  check(typeof value==='string'&&Buffer.byteLength(value)<=512&&value===value.normalize('NFC')&&
    Buffer.from(value,'utf8').toString('utf8')===value&&
    value.length>0&&!/^[/.]/.test(value)&&!/[\\\x00-\x1f\x7f:]/.test(value)&&
    !value.split('/').some((p,i,a)=>p==='.'||p==='..'||!p&&!(rule&&i===a.length-1)),'INVALID_DOCUMENT_PATH',409);
  check(!value.split('/').some(p=>['.git','.ssh','.codex','.agents'].includes(p.toLowerCase())),'PROTECTED_DOCUMENT_PATH',403);
}
const matches=(file:string,rules:string[])=>rules.some(rule=>rule.endsWith('/')?file.startsWith(rule):file===rule);
export function documentAllowed(policy:DocumentationPolicy,file:string,write=true) {
  documentPath(file);
  check(/\.md$/i.test(file)&&!matches(file,policy.protected)&&
    (matches(file,policy.allowed)||!write&&matches(file,policy.sources)),'DOCUMENT_PATH_FORBIDDEN',403);
  if(write)check(!['agents.md','second_brain.md','office_rules.md'].includes(file.split('/').at(-1)!.toLowerCase()),'PROTECTED_DOCUMENT_PATH',403);
}
export function documentation(binding:OfficeBinding) {
  check(binding.policy.publication==='verified-git-target'&&binding.policy.documentation,'DOCUMENTATION_PROFILE_REQUIRED',409);
  const p=binding.policy.documentation;
  fields(p as unknown as Record<string,unknown>,['version','target','allowed','protected','sources','reviewers','maxFiles','maxFileBytes','maxTotalBytes','validation','sourceRegistry']);
  check(p.version===1&&/^[a-z0-9][a-z0-9_-]{0,99}$/.test(p.target),'INVALID_DOCUMENTATION_POLICY',409);
  for(const name of ['allowed','protected','sources'] as const){
    check(Array.isArray(p[name])&&p[name].length<=128&&(name!=='allowed'||p[name].length>0),'INVALID_DOCUMENTATION_POLICY',409);
    p[name].forEach(value=>documentPath(value,true));check(new Set(p[name]).size===p[name].length,'INVALID_DOCUMENTATION_POLICY',409);
  }
  fields(p.reviewers as unknown as Record<string,unknown>,['writing','analysis','editing']);
  check(Object.values(p.reviewers).length===3&&Object.values(p.reviewers).every(n=>Number.isSafeInteger(n)&&n>=1&&n<=9),'INVALID_REVIEW_QUORUM',409);
  for(const [name,maximum]of [['maxFiles',CHANGE_LIMITS.files],['maxFileBytes',CHANGE_LIMITS.fileBytes],['maxTotalBytes',CHANGE_LIMITS.totalBytes]] as const)
    check(Number.isSafeInteger(p[name])&&p[name]>0&&p[name]<=maximum,'INVALID_CHANGE_LIMIT',409);
  if(p.validation!==undefined){
    check(p.validation&&typeof p.validation.id==='string'&&/^[a-z0-9._-]{1,60}$/.test(p.validation.id)&&
      typeof p.validation.digest==='string'&&digest.test(p.validation.digest),'INVALID_DOCUMENT_VALIDATION_POLICY',409);
    fields(p.validation,['id','digest']);
  }
  if(p.sourceRegistry!==undefined){
    check(p.sourceRegistry&&p.validation&&p.sourceRegistry.format==='wiki-source-pages-v1'&&p.sourceRegistry.path===SOURCE_REGISTRY,
      'INVALID_SOURCE_REGISTRY_POLICY',409);
    fields(p.sourceRegistry,['format','path','sourceIds']);
    const ids=p.sourceRegistry.sourceIds;
    if(ids!==undefined)check(Array.isArray(ids)&&ids.length>0&&ids.length<=64&&new Set(ids).size===ids.length&&
      ids.every(id=>typeof id==='string'&&/^[A-Za-z0-9._-]{1,80}$/.test(id)),'INVALID_SOURCE_REGISTRY_POLICY',409);
  }
  return p;
}
export function changeFiles(binding:OfficeBinding,files:ChangedFile[],derived=false) {
  const p=documentation(binding);check(Array.isArray(files)&&files.length>0&&files.length<=p.maxFiles+(derived&&p.sourceRegistry?1:0),'CHANGESET_FILE_LIMIT',409);
  const names=new Set<string>();let total=0;
  let pages=0;
  for(const f of files){
    fields(f as unknown as Record<string,unknown>,['path','operation','before','after','bytes']);
    const registry=derived&&f.path===SOURCE_REGISTRY;
    if(registry)check(f.operation==='update','INVALID_SOURCE_REGISTRY_CHANGE',409);
    else {documentAllowed(p,f.path);pages++;}
    check(!names.has(f.path.toLowerCase()),'DUPLICATE_DOCUMENT_PATH',409);names.add(f.path.toLowerCase());
    check((f.operation==='create'&&f.before===null||f.operation==='update'&&typeof f.before==='string'&&digest.test(f.before))&&
      digest.test(f.after)&&Number.isSafeInteger(f.bytes)&&f.bytes>=0&&f.bytes<=(registry?SOURCE_REGISTRY_LIMIT:p.maxFileBytes),'INVALID_CHANGED_FILE',409);
    total+=f.bytes;
  }
  check(pages>0&&pages<=p.maxFiles,'CHANGESET_FILE_LIMIT',409);
  check(total<=p.maxTotalBytes,'CHANGESET_BYTE_LIMIT',409);
  return [...files].sort((a,b)=>Buffer.compare(Buffer.from(a.path),Buffer.from(b.path)));
}
export function changeDigest(base:string,files:ChangedFile[]) {
  check(gitSha(base),'INVALID_BASE_COMMIT',409);return fingerprint(canonical({version:1,base,files}));
}
export function verifiedChanges(binding:OfficeBinding,value:ChangeSet) {
  check(value?.version===1&&gitSha(value.base)&&gitSha(value.sha),'INVALID_CHANGESET',409);
  const files=changeFiles(binding,value.files,true);
  check(canonical(files)===canonical(value.files)&&changeDigest(value.base,files)===value.digest,'CHANGESET_DIGEST_MISMATCH',409);return value;
}
