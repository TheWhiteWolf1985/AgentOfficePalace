import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { OfficeBinding, Policy } from './contract.js';
import { check, fields, RequestError, text } from './contract.js';
import { approvedPolicy, policyHash } from './policy.js';
import { CONTROLLED_BUILD_QUALIFIED, DOCUMENTATION_BUILD_QUALIFIED } from './qualification.js';
import { ForgejoAuditSocket } from './audit-socket.js';
import type { PolicyAdoption, ValidatorRefresh } from './document-workflow.js';
import { canonical } from './security.js';
import { DocumentValidator } from './document-validation.js';

export function privateFile(file:string) {
  check(path.isAbsolute(file),'INVALID_PRIVATE_FILE');const s=lstatSync(file);
  check(s.isFile()&&!s.isSymbolicLink()&&s.size<=262_144,'INVALID_PRIVATE_FILE');
  if(process.platform!=='win32')check((s.mode&0o077)===0,'INVALID_PRIVATE_FILE');
  return readFileSync(file,'utf8');
}

/** Shared with startup. Only read static configuration and pinned files here.
 * No tracker traffic, SQLite, notifications, socket calls or ownership changes. */
export function requestConfiguration(file:string) {
  const config=JSON.parse(privateFile(file));
  check(config.version===1&&['read-only','controlled'].includes(config.mode)&&typeof config.instance==='string'&&
    /^[a-f0-9-]{36}$/.test(config.instance)&&Array.isArray(config.offices),'INVALID_REQUEST_CONFIGURATION');
  const bindings=config.offices as OfficeBinding[];
  const controlled=config.mode==='controlled';
  check(config.permanentMachineGrants===undefined||typeof config.permanentMachineGrants==='boolean'&&
    (!config.permanentMachineGrants||controlled),'INVALID_REQUEST_CONFIGURATION');
  if(controlled){
    check(CONTROLLED_BUILD_QUALIFIED && bindings.length===1,'INVALID_REQUEST_CONFIGURATION',409);
    bindings.forEach(approvedPolicy);
  }
  const binding=bindings[0];
  const documents=controlled&&binding.policy.publication==='verified-git-target';
  if(documents)check(DOCUMENTATION_BUILD_QUALIFIED,'DOCUMENTATION_RUNTIME_NOT_QUALIFIED',409);
  const auditSocket=controlled&&config.auditSocket!==undefined?new ForgejoAuditSocket(config.auditSocket.path,config.auditSocket.uid):undefined;
  if(controlled)check(auditSocket
    ? config.auditTokenFile===undefined&&config.organizationAudit
    : typeof config.auditTokenFile==='string','INVALID_REQUEST_AUDIT_CONFIGURATION',409);
  const validation=documents?binding.policy.documentation?.validation:undefined;
  if(documents)check(Boolean(validation)===Boolean(config.documentValidation),'DOCUMENT_VALIDATION_NOT_CONFIGURED',409);
  const validator=validation?new DocumentValidator(config.documentValidation.program,config.documentValidation.pins,validation.digest):undefined;
  const historicalPolicies=new Map<string,Policy>();
  if(config.historicalPoliciesFile!==undefined){
    check(documents,'INVALID_HISTORICAL_POLICIES',409);
    const entries=JSON.parse(privateFile(config.historicalPoliciesFile));
    check(Array.isArray(entries)&&entries.length<=16,'INVALID_HISTORICAL_POLICIES',409);
    for(const entry of entries){
      fields(entry,['office','hash','policy']);
      check(entry.office===binding.id&&entry.policy?.publication==='verified-git-target'&&
        entry.policy.revision<binding.policy.revision&&entry.hash===policyHash(entry.policy)&&
        !historicalPolicies.has(entry.hash),'INVALID_HISTORICAL_POLICIES',409);
      approvedPolicy({...binding,policy:entry.policy});historicalPolicies.set(entry.hash,entry.policy);
    }
  }
  const adoptions=():(PolicyAdoption|ValidatorRefresh)[]=>{
    if(config.policyAdoptionsFile===undefined)return [];
    const records=JSON.parse(privateFile(config.policyAdoptionsFile));
    check(Array.isArray(records)&&records.length<=32,'INVALID_POLICY_ADOPTIONS',409);
    for(const record of records){
      if(record.mode==='validator-refresh'){
        fields(record,['request','previous','target','revision','mode','sequence']);
        const previous=historicalPolicies.get(record.previous);
        const expected=structuredClone(previous);
        check(expected?.documentation?.validation&&validation&&expected.documentation.validation.digest!==validation.digest&&
          typeof record.request==='string'&&/^[a-f0-9-]{36}$/.test(record.request)&&
          [record.revision,record.sequence].every(n=>Number.isSafeInteger(n)&&n>=1)&&
          record.target===policyHash(binding.policy),'INVALID_VALIDATOR_REFRESH',409);
        expected.documentation.validation.digest=validation.digest;
        expected.revision=binding.policy.revision;
        check(canonical(expected)===canonical(binding.policy),'INVALID_VALIDATOR_REFRESH',409);
        continue;
      }
      fields(record,['request','previous','target','revision','clarification','criteria']);
      check(typeof record.request==='string'&&/^[a-f0-9-]{36}$/.test(record.request)&&
        typeof record.previous==='string'&&typeof record.target==='string'&&/^[a-f0-9]{64}$/.test(record.previous)&&/^[a-f0-9]{64}$/.test(record.target)&&
        record.previous!==record.target&&Number.isSafeInteger(record.revision)&&record.revision>=2&&
        Array.isArray(record.criteria)&&record.criteria.length>0&&record.criteria.length<=20,'INVALID_POLICY_ADOPTIONS',409);
      check(text(record.clarification)===record.clarification&&record.criteria.every((c:unknown)=>text(c,500)===c)&&
        new Set(record.criteria).size===record.criteria.length,'INVALID_POLICY_ADOPTIONS',409);
    }
    return records;
  };
  if(documents)adoptions();
  return {config,bindings,controlled,binding,documents,auditSocket,validator,historicalPolicies,adoptions};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    check(process.argv.length===3,'INVALID_REQUEST_CONFIGURATION');
    requestConfiguration(process.argv[2]);
    console.log('Office policy preflight OK');
  } catch (error) {
    // Config filenames, data, exception text and stacks can contain private information.
    const code=error instanceof RequestError ? error.code : 'INVALID_REQUEST_CONFIGURATION';
    console.error('Office policy preflight failed: '+code);
    process.exitCode=1;
  }
}
