import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, realpathSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { check, RequestError, type ChangeSet, type ChangedFile, type OfficeBinding } from './contract.js';
import { changeDigest, changeFiles, documentAllowed, documentation, gitSha, SOURCE_REGISTRY, SOURCE_REGISTRY_LIMIT } from './changes.js';
import { privateGitEnvironment, type GitIdentity } from './fence.js';
import { authorizeRequestEffect } from './effects.js';
import { REGISTRY, REGISTRY_LIMIT } from './wiki-metadata.js';
import { fingerprint } from './security.js';

export type GitRun=(args:string[],input?:Buffer,extra?:NodeJS.ProcessEnv,maximum?:number)=>Promise<Buffer>;
/** Shared backend-only bare object store. No credentials or repository shell in an agent. */
export class DocumentGit {
  readonly remote:string;
  private queue:Promise<unknown>=Promise.resolve();
  readonly run:GitRun;
  constructor(readonly directory:string,private identity:GitIdentity,runner?:GitRun){
    mkdirSync(directory,{recursive:true,mode:0o700});
    check(path.isAbsolute(directory)&&realpathSync(directory)===directory&&!lstatSync(directory).isSymbolicLink(),'INVALID_DOCUMENT_STORE');
    this.remote=new URL(identity.repository+'.git',identity.server).href;
    const remote=new URL(this.remote);check(remote.protocol==='https:'&&!remote.username&&!remote.password&&!remote.search&&!remote.hash&&/^[\w.-]+\/[\w.-]+$/.test(identity.repository),'INVALID_DOCUMENT_REMOTE');
    this.run=runner??((args,input=Buffer.alloc(0),extra={},maximum=4_194_304)=>new Promise((resolve,reject)=>{
      const child=spawn('git',['--git-dir',directory,...args],{env:{...privateGitEnvironment(identity),...extra},stdio:['pipe','pipe','pipe'],windowsHide:true});
      const chunks:Buffer[]=[];let size=0;const timer=setTimeout(()=>child.kill('SIGKILL'),30_000);
      child.stdout.on('data',chunk=>{size+=chunk.length;if(size>maximum){reject(new RequestError('DOCUMENT_GIT_OUTPUT_LIMIT',503));child.kill('SIGKILL');}else chunks.push(chunk);});
      child.stderr.resume();child.stdin.on('error',()=>{});child.once('error',()=>{clearTimeout(timer);reject(new RequestError('DOCUMENT_GIT_UNAVAILABLE',503));});
      child.once('close',code=>{clearTimeout(timer);if(code===0&&size<=maximum)resolve(Buffer.concat(chunks));else reject(new RequestError('DOCUMENT_GIT_REJECTED',409));});child.stdin.end(input);
    }));
  }
  private exclusive<T>(go:()=>Promise<T>){const result=this.queue.then(go,go);this.queue=result.catch(()=>{});return result;}
  private async init(){if(!existsSync(path.join(this.directory,'HEAD')))await this.run(['init','--bare']);}
  private async fetch(branch:string){
    check(/^[A-Za-z0-9_-][A-Za-z0-9_./-]{0,150}$/.test(branch)&&!branch.includes('..'),'INVALID_DOCUMENT_BRANCH');
    await this.init();await this.run(['fetch','--no-tags',this.remote,'refs/heads/'+branch]);
    const sha=(await this.run(['rev-parse','FETCH_HEAD'])).toString().trim();check(gitSha(sha),'INVALID_BASE_COMMIT');return sha;
  }
  head(branch:string){return this.exclusive(()=>this.fetch(branch));}
  async entries(binding:OfficeBinding,sha:string,prefix='',after=''){
    check(gitSha(sha),'INVALID_BASE_COMMIT');const p=documentation(binding);
    const raw=await this.run(['ls-tree','-rz','--full-tree',sha]);
    const result:{path:string;bytes?:number}[]=[];
    for(const entry of new TextDecoder('utf-8',{fatal:true}).decode(raw).split('\0').filter(Boolean)){
      const cut=entry.indexOf('\t'),header=entry.slice(0,cut).split(' '),file=entry.slice(cut+1);
      if(header[0]!=='100644'||!file.startsWith(prefix)||Buffer.compare(Buffer.from(file),Buffer.from(after))<=0)continue;
      try{documentAllowed(p,file,false);}catch{continue;}result.push({path:file});
    }
    result.sort((a,b)=>Buffer.compare(Buffer.from(a.path),Buffer.from(b.path)));
    return {files:result.slice(0,50),next:result.length>50?result[49].path:null,base:sha};
  }
  async diff(binding:OfficeBinding,previous:string,current:string,file:string){
    documentAllowed(documentation(binding),file);
    check(gitSha(previous)&&gitSha(current),'INVALID_BASE_COMMIT');
    return this.run(['--literal-pathspecs','diff','--no-ext-diff','--no-textconv','--no-renames',
      '--no-color',previous,current,'--',file]);
  }
  async read(binding:OfficeBinding,sha:string,file:string){
    documentAllowed(documentation(binding),file,false);
    return this.readObject(sha,file,documentation(binding).maxFileBytes);
  }
  private async readObject(sha:string,file:string,limit:number){
    check(gitSha(sha),'INVALID_BASE_COMMIT');
    const tree=(await this.run(['--literal-pathspecs','ls-tree','-z',sha,'--',file])).toString();check(tree,'SOURCE_MISSING',404);check(tree.startsWith('100644 blob ')&&tree.endsWith('\t'+file+'\0')&&tree.split('\0').length===2,'SOURCE_NOT_REGULAR',409);
    const bytes=await this.run(['show',sha+':'+file],undefined,undefined,limit);
    try{new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw new RequestError('DOCUMENT_NOT_UTF8',409);}return bytes;
  }
  async previous(binding:OfficeBinding,sha:string,file:string){
    documentAllowed(documentation(binding),file);check(gitSha(sha),'INVALID_BASE_COMMIT');
    const tree=(await this.run(['--literal-pathspecs','ls-tree','-z',sha,'--',file])).toString();
    if(!tree)return null;check(tree,'SOURCE_MISSING',404);check(tree.startsWith('100644 blob ')&&tree.endsWith('\t'+file+'\0')&&tree.split('\0').length===2,'SOURCE_NOT_REGULAR',409);
    return fingerprint((await this.read(binding,sha,file)).toString('utf8'));
  }
  stage(binding:OfficeBinding,request:string,attempt:number,base:string,branch:string,files:ChangedFile[],content:(digest:string)=>Buffer,actor:string,previous?:ChangeSet){
    return this.exclusive(async()=>{
      files=changeFiles(binding,files,true);check(gitSha(base)&&/^[a-f0-9-]{36}$/.test(request)&&Number.isSafeInteger(attempt)&&attempt>0,'INVALID_CHANGESET');
      await this.fetch(branch);const target='refs/heads/aop/'+request+'/attempt/'+attempt;
      const manifest=changeDigest(base,files),message='Office changeset '+request+' attempt '+attempt+' manifest '+manifest;
      const remote=(await this.run(['ls-remote','--refs',this.remote,target])).toString().trim();
      const existing=remote?remote.split(/\s/)[0]:undefined;
      if(existing&&existing!==previous?.sha){
        check(gitSha(existing),'INVALID_CHANGESET');await this.run(['fetch','--no-tags',this.remote,target]);
        check((await this.run(['log','-1','--format=%s',existing])).toString().trim()===message,'CHANGESET_REMOTE_CONFLICT',409);
        await this.verify(base,existing,files);return {version:1 as const,base,sha:existing,digest:manifest,files,author:actor};
      }
      check(!previous||existing===previous.sha,'CHANGESET_REMOTE_CONFLICT',409);
      for(const f of files){
        const bytes=content(f.after);check(bytes.length===f.bytes&&fingerprint(bytes.toString('utf8'))===f.after&&Buffer.from(bytes.toString('utf8')).equals(bytes),'DOCUMENT_BLOB_MISMATCH',409);
        const old=(await this.run(['ls-tree',base,'--',f.path])).toString();
        if(f.operation==='create')check(!old,'DOCUMENT_ALREADY_EXISTS',409);
        else check(old.startsWith('100644 blob ')&&fingerprint((await (f.path===SOURCE_REGISTRY?
          this.readObject(base,f.path,SOURCE_REGISTRY_LIMIT):this.read(binding,base,f.path))).toString('utf8'))===f.before,
          'DOCUMENT_BASE_CHANGED',409);
      }
      const index=path.join(this.directory,'index-'+randomUUID());
      try{
        const env={GIT_INDEX_FILE:index};await this.run(['read-tree',base],undefined,env);
        for(const f of files){const blob=(await this.run(['hash-object','-w','--stdin'],content(f.after))).toString().trim();
          await this.run(['update-index','-z','--index-info'],Buffer.from('100644 '+blob+'\t'+f.path+'\0'),env);}
        const tree=(await this.run(['write-tree'],undefined,env)).toString().trim();
        const sha=(await this.run(['commit-tree',tree,'-p',previous?.sha??base,'-m',message])).toString().trim();
        await this.verify(base,sha,files);authorizeRequestEffect(binding);
        await this.run(['push','--porcelain','--force-with-lease='+target+':'+(previous?.sha??''),this.remote,sha+':'+target]);
        return {version:1 as const,base,sha,digest:manifest,files,author:actor};
      }finally{if(existsSync(index))unlinkSync(index);}
    });
  }
  async verify(base:string,sha:string,files:ChangedFile[]){
    check(gitSha(base)&&gitSha(sha),'INVALID_CHANGESET');
    const raw=new TextDecoder('utf-8',{fatal:true}).decode(await this.run(['diff','--raw','--no-abbrev','--no-renames','-z',base,sha])).split('\0');
    const actual:{path:string;operation:string}[]=[];
    for(let i=0;i<raw.length-1;i+=2){const h=raw[i].split(' ');check(h[1]==='100644'&&['A','M'].includes(h[4])&&h[0]===(h[4]==='A'?':000000':':100644'),'UNSUPPORTED_DOCUMENT_CHANGE',409);
      actual.push({path:raw[i+1],operation:h[4]==='A'?'create':'update'});}
    actual.sort((a,b)=>Buffer.compare(Buffer.from(a.path),Buffer.from(b.path)));
    check(JSON.stringify(actual)===JSON.stringify(files.map(f=>({path:f.path,operation:f.operation}))),'CHANGESET_COVERAGE_MISMATCH',409);
    for(const f of files){const bytes=await this.run(['show',sha+':'+f.path],undefined,undefined,
      f.path===SOURCE_REGISTRY?SOURCE_REGISTRY_LIMIT:CHANGE_FILE_LIMIT);
      check(bytes.length===f.bytes&&fingerprint(bytes.toString('utf8'))===f.after&&Buffer.from(bytes.toString('utf8')).equals(bytes),'CHANGESET_CONTENT_MISMATCH',409);}
  }
}
const CHANGE_FILE_LIMIT=1_048_576;
