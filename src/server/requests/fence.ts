import { randomUUID } from 'node:crypto';
import { mkdirSync, existsSync, lstatSync, realpathSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { check, RequestError } from './contract.js';

export const OWNER_REF = 'refs/heads/aop-control';
export interface OwnerState { version: 1; repositoryId: number; instance: string; generation: number; holder: string|null }
export interface GitIdentity { server: string; repository: string; login: string; token: ()=>string; ca?: string }

/** Git credentials are process environment only; no URL credentials, credential helpers or hooks. */
export function privateGitEnvironment(identity: GitIdentity): NodeJS.ProcessEnv {
  const env:NodeJS.ProcessEnv={};
  for(const name of ['PATH','SystemRoot','TEMP','TMP','HOME'])if(process.env[name])env[name]=process.env[name];
  const nullFile=process.platform==='win32'?'NUL':'/dev/null';
  const options:[string,string][]=[['credential.helper',''],['core.hooksPath',nullFile],['http.followRedirects','false'],
    ['http.sslVerify','true'],['http.extraHeader','Authorization: Basic '+Buffer.from(identity.login+':'+identity.token()).toString('base64')]];
  if(identity.ca)options.push(['http.sslCAInfo',identity.ca]);
  options.forEach(([key,value],i)=>{env['GIT_CONFIG_KEY_'+i]=key;env['GIT_CONFIG_VALUE_'+i]=value;});
  Object.assign(env,{GIT_CONFIG_COUNT:String(options.length),GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:nullFile,GIT_TERMINAL_PROMPT:'0',
    GIT_AUTHOR_NAME:'Office request control',GIT_AUTHOR_EMAIL:'control@office.invalid',GIT_COMMITTER_NAME:'Office request control',GIT_COMMITTER_EMAIL:'control@office.invalid'});
  return env;
}
export async function privateGit(directory:string,identity:GitIdentity,args:string[],input=''):Promise<string> {
  return new Promise((resolve,reject)=>{
    const child=spawn('git',['--git-dir',directory,...args],{env:privateGitEnvironment(identity),stdio:['pipe','pipe','pipe'],windowsHide:true});
    // 'exit' may arrive before the last Git stdout events. A partial lease or
    // ref is indistinguishable from an ownership change, so wait for 'close'.
    const chunks:Buffer[]=[];let size=0;
    const timer=setTimeout(()=>{
      child.kill('SIGKILL');child.stdout.destroy();child.stderr.destroy();
      reject(new RequestError('PROVIDER_GIT_REJECTED',409));
    },10_000);
    child.stdout.on('data',(chunk:Buffer)=>{
      size+=chunk.length;
      if(size>65_536)child.kill('SIGKILL');else chunks.push(chunk);
    });
    child.stderr.resume();child.stdin.on('error',()=>{});
    child.once('error',()=>{clearTimeout(timer);reject(new RequestError('PROVIDER_GIT_UNAVAILABLE',503));});
    child.once('close',code=>{
      clearTimeout(timer);
      if(code===0&&size<=65_536)resolve(Buffer.concat(chunks).toString('utf8').trim());
      else reject(new RequestError('PROVIDER_GIT_REJECTED',409));
    });
    child.stdin.end(input);
  });
}
/** One non-persisted process nonce. Cold clones/restores cannot inherit an active lease. */
export class ForgejoFence {
  private readonly boot=randomUUID();
  private tail:Promise<unknown>=Promise.resolve();
  readonly remote:string;
  constructor(readonly directory:string,private identity:GitIdentity,readonly instance:string,readonly repositoryId:number,readonly generation:number) {
    const url=new URL(identity.server);
    check(url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==='/'&&
      /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(identity.repository),'INVALID_TRACKER_SERVER');
    check(path.isAbsolute(directory)&&Number.isSafeInteger(generation)&&generation>0,'INVALID_OWNER');
    mkdirSync(directory,{recursive:true,mode:0o700});
    check(!lstatSync(directory).isSymbolicLink()&&realpathSync(directory)===directory,'INVALID_OWNER_DIRECTORY');
    this.remote=new URL(identity.repository+'.git',url).href;
  }
  private exclusive<T>(go:()=>Promise<T>):Promise<T> {
    const run=this.tail.then(go,go);this.tail=run.catch(()=>{});return run;
  }
  private async init() { if(!existsSync(path.join(this.directory,'HEAD')))await privateGit(this.directory,this.identity,['init','--bare']); }
  private async read() {
    await this.init();
    const refs=await privateGit(this.directory,this.identity,['ls-remote','--refs',this.remote,OWNER_REF]);
    check(/^[a-f0-9]{40,64}\s+refs\/heads\/aop-control$/.test(refs),'OWNER_NOT_PROVISIONED',409);
    const sha=refs.split(/\s/)[0];
    await privateGit(this.directory,this.identity,['fetch','--no-tags','--depth=1',this.remote,OWNER_REF]);
    check(await privateGit(this.directory,this.identity,['rev-parse','FETCH_HEAD'])===sha,'OWNER_CHANGED',409);
    let state:OwnerState;
    try {state=JSON.parse(await privateGit(this.directory,this.identity,['show','FETCH_HEAD:lease.json']));}
    catch {throw new RequestError('INVALID_OWNER_STATE',409);}
    check(state.version===1&&state.repositoryId===this.repositoryId&&Number.isSafeInteger(state.generation)&&state.generation>0&&
      typeof state.instance==='string'&&(state.holder===null||typeof state.holder==='string'),'INVALID_OWNER_STATE',409);
    return {sha,state};
  }
  private async write(state:OwnerState,expected:string|null) {
    await this.init();
    const blob=await privateGit(this.directory,this.identity,['hash-object','-w','--stdin'],JSON.stringify(state)+'\n');
    const tree=await privateGit(this.directory,this.identity,['mktree'],'100644 blob '+blob+'\tlease.json\n');
    const commit=await privateGit(this.directory,this.identity,['commit-tree',tree,...(expected?['-p',expected]:[]),'-m','Office ownership generation '+state.generation]);
    await privateGit(this.directory,this.identity,['push','--porcelain','--force-with-lease='+OWNER_REF+':'+(expected??''),this.remote,commit+':'+OWNER_REF]);
  }
  /** Explicit provisioning only, before branch protections/ordinary controller operation. */
  provision() {return this.exclusive(async()=>{
    const state:OwnerState={version:1,repositoryId:this.repositoryId,instance:this.instance,generation:this.generation,holder:null};
    await this.write(state,null);return state;
  });}
  claim() {return this.exclusive(async()=>{
    const {sha,state}=await this.read();
    check(state.instance===this.instance&&state.generation===this.generation,'OWNER_FENCED',409);
    if(state.holder===this.boot)return;
    check(state.holder===null,'OWNER_ACTIVE_OR_RECOVERY_REQUIRED',409);
    try{await this.write({...state,holder:this.boot},sha);}
    catch(error){const observed=await this.read();if(observed.state.holder!==this.boot)throw error;}
    const after=await this.read();check(after.state.holder===this.boot&&after.state.generation===this.generation,'OWNER_FENCED',409);
  });}
  assert() {return this.exclusive(async()=>{
    const {state}=await this.read();check(state.instance===this.instance&&state.generation===this.generation&&state.holder===this.boot,'OWNER_FENCED',409);
  });}
  release(drained:boolean) {return this.exclusive(async()=>{
    check(drained,'OWNER_HAS_UNCERTAIN_EFFECTS',409);const {sha,state}=await this.read();
    check(state.holder===this.boot&&state.generation===this.generation&&state.instance===this.instance,'OWNER_FENCED',409);
    await this.write({...state,holder:null},sha);
  });}
  /** Operator-only provisioning. The callback must revoke and verify the former provider principal. */
  transfer(fenceFormer: (old:OwnerState)=>Promise<void>) {return this.exclusive(async()=>{
    const {sha,state}=await this.read();
    check(this.generation>state.generation,'OWNER_GENERATION_MUST_ADVANCE',409);
    await fenceFormer(state);
    await this.write({version:1,repositoryId:this.repositoryId,instance:this.instance,generation:this.generation,holder:null},sha);
  });}
}
