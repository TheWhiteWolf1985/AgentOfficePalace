import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { pluginImageTag } from '../plugin-service.js';
import { docker, dockerPrefix, cliEnv } from '../workers/docker.js';
import { binScript } from '../workers/process.js';
import { validatorIds, validators, type ValidatorId, type ValidatorPhase } from '../../shared/validators.js';
import { check, type RequestRow } from './contract.js';
import { settings, settingsDigest } from './validator-settings.js';
import { REGISTRY } from './wiki-metadata.js';
import type { RequestStore } from './store.js';
import type { DocumentGit } from './document-git.js';

type Report={id:ValidatorId; status:'PASSED'|'WARNING'|'FAILED'|'ERROR'; errors:number; warnings:number; issues:{rule:string;document:number|null}[]};
type Runner=(git:DocumentGit,changes:NonNullable<RequestRow['changes']>,checks:ValidatorId[])=>Promise<Report[]>;

const isolated:Runner=async(git,changes,checks)=>{
  const script=binScript('plugin-skills/service.mjs');
  check(script&&(await docker(['info','--format','{{json .SecurityOptions}}'])).includes('"name=rootless"'),'VALIDATOR_RUNTIME_REQUIRED');
  const catalog=JSON.parse(readFileSync(path.join(path.dirname(script),'validators/manifest.json'),'utf8'));
  check(catalog.version===1&&catalog.profile==='llm-wiki'&&catalog.validators.map((v:{id:string})=>v.id).join(',')===validatorIds.join(','),'VALIDATOR_MANIFEST_INVALID');
  const tag=await pluginImageTag(path.dirname(script));
  const image=await docker(['image','inspect','--format','{{.Id}}',tag]);
  check(/^sha256:[a-f0-9]{64}$/.test(image),'VALIDATOR_IMAGE_MISSING');
  await git.verify(changes.base,changes.sha,changes.files);
  const raw=await git.run(['ls-tree','-r','-z',changes.sha],undefined,undefined,6*1024*1024);
  const tree=new TextDecoder('utf-8',{fatal:true}).decode(raw).split('\0').slice(0,-1).map(entry=>{
    const m=/^100(?:644|755) blob ([a-f0-9]{40})\t([^\r\n\t]+)$/.exec(entry);
    check(m,'UNSUPPORTED_VALIDATION_TREE');
    return [m[2],m[1]];
  });
  const changed=changes.files.filter(f=>f.path!==REGISTRY).map(f=>f.path);
  const header=JSON.stringify({version:1,checks,tree,changed})+'\n';
  check(tree.length>0&&tree.length<=25000&&Buffer.byteLength(header)<8388608,'VALIDATION_TREE_LIMIT');
  const blobs=await git.run(['cat-file','--batch'],Buffer.from(tree.map(t=>t[1]+'\n').join('')),undefined,194*1024*1024);
  const name='aop-validator-'+randomUUID();
  const output=await new Promise<string>((resolve,reject)=>{
    const child=spawn('docker',[...dockerPrefix(),'run','--rm','--pull=never','--name',name,'-i','--network=none',
      '--read-only','--cap-drop=ALL','--security-opt=no-new-privileges','--user=65534:65534',
      '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777','--memory=768m','--pids-limit=24','--cpus=1',
      '--entrypoint','python3',image,'-IB','/app/validators/runner.py'],{env:cliEnv(),stdio:['pipe','pipe','ignore']});
    let result='';
    const stop=()=>{child.kill('SIGKILL');void docker(['rm','-f',name]).catch(()=>{});reject(Error('VALIDATOR_LIMIT'));};
    const timer=setTimeout(stop,60000);
    child.once('error',()=>{clearTimeout(timer);reject(Error('VALIDATOR_UNAVAILABLE'));});
    child.once('close',code=>{clearTimeout(timer);if(code===0)resolve(result);else reject(Error('VALIDATOR_ABORTED'));});
    child.stdout.on('data',chunk=>{result+=chunk;if(result.length>16384)stop();});
    child.stdin.on('error',()=>{});child.stdin.write(header);child.stdin.end(blobs);
  });
  const reports=JSON.parse(output);
  check(Array.isArray(reports)&&reports.length===checks.length,'VALIDATOR_OUTPUT');
  return reports.map((r,i)=>{
    check(r.id===checks[i]&&['PASSED','WARNING','FAILED','ERROR'].includes(r.status)&&Number.isSafeInteger(r.errors)&&r.errors>=0&&
      (r.status==='FAILED')===(r.errors>0)&&Number.isSafeInteger(r.warnings)&&r.warnings>=0&&Array.isArray(r.issues)&&r.issues.length<=20,'VALIDATOR_OUTPUT');
    const issues=r.issues.map((v:Report['issues'][number])=>{
      check(['SOURCE_BACKLINK','CITATION','LINK','SECTION','SOURCE','EXCERPT','ORPHAN','DUPLICATE','SCHEMA','RULE'].includes(v.rule)&&
        (v.document===null||Number.isSafeInteger(v.document)&&v.document>=0&&v.document<changed.length),'VALIDATOR_OUTPUT');
      return {rule:v.rule,document:v.document};
    });
    return {id:r.id,status:r.status,errors:r.errors,warnings:r.warnings,issues};
  });
};

export class OfficeValidators {
  private last?:{key:string;reports:Report[]};
  constructor(private dataDir:string,private store:RequestStore,private git:DocumentGit,private runner:Runner=isolated){}
  config(row:RequestRow){return settings(this.dataDir,row.office);}
  list(row:RequestRow){
    const config=this.config(row);
    return validatorIds.filter(id=>config?.checks[id]).map(id=>({id,name:validators[id],version:1,...config!.checks[id]}));
  }
  async evaluate(row:RequestRow,actor:string,phase:ValidatorPhase|'manual',id?:unknown){
    const config=this.config(row);
    const enabled=this.list(row);
    const selected=enabled.filter(c=>phase==='manual'?c.id===id:phase==='pr'||c.phase===phase);
    if(phase==='manual')check(selected.length===1,'VALIDATOR_DISABLED',403);
    if(!selected.length)return [];
    const changes=row.changes;check(changes,'NO_CHANGESET',409);
    const version=settingsDigest(config);
    const key=[row.id,row.revision,row.attempt,changes.sha,changes.digest,row.policyHash,version,new Date().toISOString().slice(0,10)].join('/');
    let reports=this.last?.key===key?this.last.reports:undefined;
    if(!reports){
      try{reports=await this.runner(this.git,changes,enabled.map(c=>c.id));}
      catch{reports=enabled.map(c=>({id:c.id,status:'ERROR',errors:0,warnings:0,issues:[]}));}
      if(!reports.some(r=>r.status==='ERROR'))this.last={key,reports};
    }
    check(version===settingsDigest(this.config(row))&&this.store.get(row.id)?.sequence===row.sequence,'REVISION_CONFLICT',409);
    const results=selected.map(c=>{
      const report=reports.find(r=>r.id===c.id);check(report,'VALIDATOR_OUTPUT');
      return {...report,version:1,required:c.required,sha:changes.sha,revision:row.revision};
    });
    this.store.event(row.id,'wiki-validation',{actor,phase,version,policy:row.policyHash,attempt:row.attempt,results});
    if(phase!=='manual'){
      const failed=results.find(r=>r.required&&r.status!=='PASSED'&&r.status!=='WARNING');
      if(failed)check(false,'VALIDATOR_'+failed.id.toUpperCase()+'_'+failed.status+'_USE_RUN_VALIDATOR',409);
    }
    return results;
  }
}
