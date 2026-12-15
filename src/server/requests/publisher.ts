import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { check,fields,RequestError, type OfficeBinding, type PublicationReceipt, type RequestRow } from './contract.js';
import { documentation, verifiedChanges } from './changes.js';
import { canonical, fingerprint } from './security.js';

export interface PublisherTarget {id:string;host:string;port:number;user:string;keyFile:string;knownHostsFile:string;remote:string;branch:string}
export interface PublicationJob {version:1;target:string;instance:string;office:string;request:string;revision:number;attempt:number;repositoryId:number;base:string;merge:string;changeSet:string;files:NonNullable<RequestRow['changes']>['files']}
export type PublisherRun=(command:object)=>Promise<unknown>;
/** Fixed, non-sensitive failure codes only. Never return the receiver's raw output. */
export function decodePublisherResponse(raw:Buffer,code:number|null):unknown {
  let response:any;
  try {response=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(raw));}
  catch {throw new RequestError('PUBLISHER_UNAVAILABLE',503);}
  const hints:Record<string,string>={
    TARGET_LOCAL_CONFLICT:'Modifiche locali su un file da pubblicare. Conservare le modifiche e risolvere il conflitto prima di riprovare.',
    TARGET_PENDING_CHANGED:'Lo stato locale e cambiato durante il tentativo. Le copie di recupero sono conservate; serve una verifica prima della ripresa.',
    TARGET_GIT_OPERATION_PENDING:'Operazione Git o conflitto gia in corso nel vault. Risolverlo prima della pubblicazione.',
    TARGET_PENDING_LIMIT:'Le modifiche pendenti superano i limiti di conservazione. Nessuna cancellazione automatica e stata eseguita.',
    TARGET_PRESERVATION_INCOMPLETE:'Copia privata di recupero mancante, incompleta o diversa. Verificarla prima della ripresa.',
    TARGET_NOT_EXCLUSIVE:'Il checkout non ha custodia di scrittura esclusiva. La pubblicazione resta bloccata.',
    TARGET_DIVERGED:'La cronologia del vault e diversa dal commit atteso. Nessuna riscrittura automatica e consentita.',
    TARGET_DIRTY:'Il target usa ancora la modalita che richiede un checkout pulito.',
    PUBLISHER_BUSY:'Un altro tentativo di pubblicazione e in corso.'
  };
  if(response?.ok===false&&typeof response.error==='string'&&Object.hasOwn(hints,response.error))
    throw new RequestError(response.error,409,hints[response.error]);
  check(code===0&&response?.ok===true,'PUBLISHER_REJECTED',409);
  return response.result;
}
/** Fixed forced-command SSH transport. Keys, checkout and shell are never exposed to an agent. */
export class SshPublisher {
  private run:PublisherRun;
  constructor(readonly target:PublisherTarget,runner?:PublisherRun){
    check(/^[a-z0-9][a-z0-9_-]{0,99}$/.test(target.id)&&/^[A-Za-z0-9.-]{1,253}$/.test(target.host)&&!target.host.startsWith('-')&&
      /^[a-z_][a-z0-9_-]{0,31}$/.test(target.user)&&Number.isSafeInteger(target.port)&&target.port>0&&target.port<=65535,'INVALID_PUBLISHER_TARGET');
    const remote=new URL(target.remote);check(remote.protocol==='https:'&&!remote.username&&!remote.password&&!remote.search&&!remote.hash,'INVALID_PUBLISHER_REMOTE');
    check(/^[A-Za-z0-9_-][A-Za-z0-9_./-]{0,150}$/.test(target.branch)&&!target.branch.includes('..'),'INVALID_PUBLISHER_BRANCH');
    if(!runner)for(const file of [target.keyFile,target.knownHostsFile]){check(path.isAbsolute(file),'INVALID_PUBLISHER_PRIVATE_FILE');const s=lstatSync(file);
      check(s.isFile()&&!s.isSymbolicLink()&&(process.platform==='win32'||(s.mode&0o077)===0),'INVALID_PUBLISHER_PRIVATE_FILE');}
    this.run=runner??(command=>new Promise((resolve,reject)=>{
      const input=canonical(command);check(Buffer.byteLength(input)<=65536,'PUBLISHER_INPUT_LIMIT');
      const args=['-F','none','-T','-p',String(target.port),'-i',target.keyFile,'-o','IdentitiesOnly=yes','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
        '-o','UserKnownHostsFile='+target.knownHostsFile,'-o','ConnectTimeout=10','-o','ClearAllForwardings=yes','-o','RequestTTY=no',target.user+'@'+target.host,'aop-publisher-v1'];
      const child=spawn('ssh',args,{stdio:['pipe','pipe','pipe'],windowsHide:true,env:{PATH:process.env.PATH,HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,SYSTEMROOT:process.env.SYSTEMROOT}});
      const chunks:Buffer[]=[];let size=0;const timer=setTimeout(()=>child.kill('SIGKILL'),90_000);
      child.stdout.on('data',b=>{size+=b.length;if(size<=65536)chunks.push(b);else child.kill('SIGKILL');});child.stderr.resume();child.stdin.on('error',()=>{});
      child.once('error',()=>{clearTimeout(timer);reject(new RequestError('PUBLISHER_UNAVAILABLE',503));});
      child.once('close',code=>{clearTimeout(timer);try{
        check(size<=65536,'PUBLISHER_RESPONSE_LIMIT',503);resolve(decodePublisherResponse(Buffer.concat(chunks),code));
      }catch(e){reject(e instanceof RequestError?e:new RequestError('PUBLISHER_UNAVAILABLE',503));}});child.stdin.end(input);
    }));
  }
  async inspect(b:OfficeBinding,instance:string){
    const policy=documentation(b),result=await this.run({operation:'inspect'}) as any;
    check(result?.version===1&&result.target===policy.target&&result.target===this.target.id&&result.instance===instance&&result.office===b.id&&
      result.repositoryId===b.repositoryId&&result.remote===this.target.remote&&result.branch===this.target.branch&&result.exclusive==='dedicated-owner'&&
      result.scopeDigest===fingerprint(canonical({allowed:policy.allowed,protected:policy.protected,maxFiles:policy.maxFiles,maxFileBytes:policy.maxFileBytes,
        maxTotalBytes:policy.maxTotalBytes,...(policy.sourceRegistry?{sourceRegistry:policy.sourceRegistry}:{})})),
      'PUBLISHER_BINDING_MISMATCH',409);return result as {head:string;wikiBacklinks?:boolean};
  }
  job(b:OfficeBinding,instance:string,row:RequestRow):PublicationJob{
    const p=documentation(b);check(row.changes&&row.publication&&row.pr?.state==='merged'&&row.office===b.id&&row.publication.target===p.target,'PUBLICATION_NOT_READY',409);
    verifiedChanges(b,row.changes);
    return {version:1,target:p.target,instance,office:b.id,request:row.id,revision:row.revision,attempt:row.attempt,repositoryId:b.repositoryId,
      base:row.changes.base,merge:row.publication.merge,changeSet:row.changes.digest,files:row.changes.files};
  }
  async apply(operation:'publish'|'verify',b:OfficeBinding,instance:string,row:RequestRow,authorize:()=>void=()=>{}){
    const job=this.job(b,instance,row);await this.inspect(b,instance);authorize();const r=await this.run({operation,job}) as PublicationReceipt;
    check(r&&r.version===1&&r.target===job.target&&r.request===job.request&&r.revision===job.revision&&r.attempt===job.attempt&&r.base===job.base&&
      r.merge===job.merge&&r.changeSet===job.changeSet&&Number.isSafeInteger(r.verifiedAt)&&r.verifiedAt>0&&r.verifiedAt<=Date.now()+60_000&&
      canonical(r.files)===canonical(job.files.map(f=>({path:f.path,sha256:f.after}))),'PUBLICATION_RECEIPT_MISMATCH',409);
    fields(r as unknown as Record<string,unknown>,['version','target','request','revision','attempt','base','merge','changeSet','files','verifiedAt','digest']);
    const {digest,...body}=r;check(digest===fingerprint(canonical(body)),'PUBLICATION_RECEIPT_MISMATCH',409);return r;
  }
}
