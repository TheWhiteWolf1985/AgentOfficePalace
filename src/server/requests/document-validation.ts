import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { check, RequestError, type ChangeSet, type ChangedFile } from './contract.js';
import { SOURCE_REGISTRY, SOURCE_REGISTRY_LIMIT } from './changes.js';

export interface ValidationReport {
  passed:boolean;
  checks:{name:string; baseline:number; newFindings:number; messages:string[]}[];
}
const sha256=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
function pinnedFile(file:string){
  check(typeof file==='string'&&path.isAbsolute(file)&&realpathSync(file)===file,'INVALID_VALIDATION_PROGRAM',409);
  const info=lstatSync(file);
  check(info.isFile()&&info.uid===0&&!(info.mode&0o022)&&info.size<=262_144,'INVALID_VALIDATION_PROGRAM',409);
  for(let parent=path.dirname(file);;parent=path.dirname(parent)){
    const dir=lstatSync(parent);
    check(dir.isDirectory()&&dir.uid===0&&!(dir.mode&0o022),'INVALID_VALIDATION_PROGRAM',409);
    if(path.dirname(parent)===parent)break;
  }
  return readFileSync(file);
}

/** Runs only an operator-pinned local checker, never a command or path supplied by an agent. */
export class DocumentValidator {
  constructor(private readonly program:string,private readonly pins:string,readonly digest:string){
    check(process.platform==='linux','DOCUMENT_VALIDATION_RUNTIME_UNSUPPORTED',409);
    this.verify();
  }
  private verify(){
    const found=sha256(sha256(pinnedFile(this.program))+':'+sha256(pinnedFile(this.pins)));
    check(found===this.digest,'DOCUMENT_VALIDATION_PROGRAM_CHANGED',409);
  }
  private invoke(payload:object,derive=false):Promise<unknown>{
    this.verify();
    return new Promise((resolve,reject)=>{
      const child=spawn('/usr/bin/python3',['-I','-B',this.program,'--pins',this.pins,...(derive?['--derive']:[])],{
        env:{PATH:'/usr/bin:/bin',LC_ALL:'C.UTF-8',HOME:'/nonexistent'},stdio:['pipe','pipe','pipe'],detached:true,
      });
      const fail=()=>{
        if(child.pid)try{process.kill(-child.pid,'SIGKILL');}catch{}
        reject(new RequestError(derive?'DOCUMENT_SOURCE_REGISTRY_UNAVAILABLE':'DOCUMENT_VALIDATION_UNAVAILABLE',503));
      };
      const timer=setTimeout(fail,derive?45_000:150_000);
      const maximum=derive?6_000_000:24_576;
      const parts:Buffer[]=[];let size=0;
      child.stdout.on('data',(part:Buffer)=>{size+=part.length;if(size>maximum)fail();else parts.push(part);});
      child.stderr.resume();child.stdin.on('error',()=>{});
      child.once('error',()=>{clearTimeout(timer);fail();});
      child.once('close',code=>{
        clearTimeout(timer);
        try{
          check(code===0&&size<=maximum,derive?'DOCUMENT_SOURCE_REGISTRY_UNAVAILABLE':'DOCUMENT_VALIDATION_UNAVAILABLE',503);
          resolve(JSON.parse(Buffer.concat(parts).toString('utf8')));
        }catch(error){reject(error);}
      });
      child.stdin.end(JSON.stringify(payload));
    });
  }
  async run(directory:string,changes:ChangeSet):Promise<ValidationReport>{
    const result=await this.invoke({directory,base:changes.base,sha:changes.sha,files:changes.files.map(f=>f.path)}) as ValidationReport;
    check(typeof result.passed==='boolean'&&Array.isArray(result.checks)&&result.checks.length>0&&result.checks.length<=8&&
      result.checks.every(c=>c&&typeof c.name==='string'&&/^[a-z0-9._-]{1,60}$/.test(c.name)&&
        Number.isSafeInteger(c.baseline)&&c.baseline>=0&&Number.isSafeInteger(c.newFindings)&&c.newFindings>=0&&
        Array.isArray(c.messages)&&c.messages.length<=12&&c.messages.every(m=>typeof m==='string'&&m.length<=320))&&
      result.passed===result.checks.every(c=>c.newFindings===0),'DOCUMENT_VALIDATION_UNAVAILABLE',503);
    return result;
  }
  async deriveRegistry(directory:string,base:string,files:{path:string;operation:ChangedFile['operation'];content:string}[],sourceIds?:string[]){
    const result=await this.invoke({directory,base,files,...(sourceIds?{sourceIds}:{})},true) as {changed:boolean;size:number;before:string;after:string;content:string};
    check(typeof result.changed==='boolean','DOCUMENT_SOURCE_REGISTRY_UNAVAILABLE',503);
    if(!result.changed)return;
    check(typeof result.content==='string'&&typeof result.before==='string'&&/^[a-f0-9]{64}$/.test(result.before),
      'DOCUMENT_SOURCE_REGISTRY_UNAVAILABLE',503);
    const contents=Buffer.from(result.content,'base64');
    check(contents.length>0&&contents.length===result.size&&contents.length<=SOURCE_REGISTRY_LIMIT&&
      contents.toString('base64')===result.content&&sha256(contents)===result.after&&result.after!==result.before,
      'DOCUMENT_SOURCE_REGISTRY_UNAVAILABLE',503);
    const entry:ChangedFile={path:SOURCE_REGISTRY,operation:'update',before:result.before,after:result.after,bytes:contents.length};
    return {entry,contents};
  }
}
