import { closeSync, existsSync, fchmodSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync,rmSync,writeSync } from 'node:fs';
import path from 'node:path';
import { check } from './contract.js';
import { CHANGE_LIMITS } from './changes.js';
import { fingerprint } from './security.js';

/** Bounded private upload transport for authenticated executors, never a requester file API. */
export class DocumentBlobs {
  constructor(readonly root:string){mkdirSync(root,{recursive:true,mode:0o700});check(path.isAbsolute(root)&&realpathSync(root)===root&&!lstatSync(root).isSymbolicLink(),'INVALID_BLOB_STORE');}
  private folder(request:string,revision:number,attempt:number){
    check(/^[a-f0-9-]{36}$/.test(request)&&Number.isSafeInteger(revision)&&revision>0&&Number.isSafeInteger(attempt)&&attempt>0,'INVALID_BLOB_SCOPE');
    const dir=path.join(this.root,request+'-'+revision+'-'+attempt);mkdirSync(dir,{mode:0o700,recursive:true});
    check(!lstatSync(dir).isSymbolicLink()&&realpathSync(dir)===dir,'INVALID_BLOB_STORE');return dir;
  }
  upload(request:string,revision:number,attempt:number,hash:string,total:number,offset:number,encoded:string){
    check(/^[a-f0-9]{64}$/.test(hash)&&Number.isSafeInteger(total)&&total>=0&&total<=CHANGE_LIMITS.fileBytes&&
      Number.isSafeInteger(offset)&&offset>=0&&offset<=total&&typeof encoded==='string'&&encoded.length<=32768&&/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded),'INVALID_DOCUMENT_CHUNK');
    const bytes=Buffer.from(encoded,'base64');check(bytes.length<=CHANGE_LIMITS.chunkBytes&&offset+bytes.length<=total&&(bytes.length>0||total===0),'INVALID_DOCUMENT_CHUNK');
    const dir=this.folder(request,revision,attempt),part=path.join(dir,hash+'.part'),done=path.join(dir,hash);
    if(existsSync(done)){const old=this.read(request,revision,attempt,hash);check(old.length===total&&old.subarray(offset,offset+bytes.length).equals(bytes),'DOCUMENT_CHUNK_CONFLICT',409);return {digest:hash,received:total,complete:true};}
    for(const candidate of [part,done])if(existsSync(candidate))check(lstatSync(candidate).isFile()&&!lstatSync(candidate).isSymbolicLink(),'INVALID_BLOB_STORE');
    const old=existsSync(part)?readFileSync(part):Buffer.alloc(0);
    if(offset<old.length){check(offset+bytes.length<=old.length&&old.subarray(offset,offset+bytes.length).equals(bytes),'DOCUMENT_CHUNK_CONFLICT',409);return {digest:hash,received:old.length,complete:false};}
    check(offset===old.length,'DOCUMENT_CHUNK_OFFSET',409);
    let quota=0,count=0;
    for(const folder of readdirSync(this.root)){const p=path.join(this.root,folder);check(lstatSync(p).isDirectory()&&!lstatSync(p).isSymbolicLink(),'INVALID_BLOB_STORE');
      for(const name of readdirSync(p)){const f=lstatSync(path.join(p,name));check(f.isFile()&&!f.isSymbolicLink(),'INVALID_BLOB_STORE');quota+=f.size;count++;}}
    check(quota+bytes.length<=67_108_864&&count<512,'DOCUMENT_BLOB_CAPACITY',503);
    const fd=openSync(part,'a',0o600);try{fchmodSync(fd,0o600);writeSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
    const received=old.length+bytes.length;
    if(received===total){const content=readFileSync(part);check(Buffer.from(content.toString('utf8')).equals(content)&&fingerprint(content.toString('utf8'))===hash,'DOCUMENT_BLOB_DIGEST_MISMATCH',409);renameSync(part,done);}
    return {digest:hash,received,complete:received===total};
  }
  read(request:string,revision:number,attempt:number,hash:string){
    check(/^[a-f0-9]{64}$/.test(hash),'INVALID_DOCUMENT_BLOB');const file=path.join(this.folder(request,revision,attempt),hash);
    const stat=lstatSync(file);check(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=CHANGE_LIMITS.fileBytes,'INVALID_DOCUMENT_BLOB');
    const bytes=readFileSync(file);check(Buffer.from(bytes.toString('utf8')).equals(bytes)&&fingerprint(bytes.toString('utf8'))===hash,'DOCUMENT_BLOB_DIGEST_MISMATCH',409);return bytes;
  }
  /** Transfer buffers only: call after a durable rejection/reset or verified completion.
   * Committed content and review/publication proofs remain in Git and the ledger. */
  release(request:string){
    check(/^[a-f0-9-]{36}$/.test(request),'INVALID_BLOB_SCOPE');const folders:string[]=[];
    for(const name of readdirSync(this.root))if(name.startsWith(request+'-')){
      check(new RegExp('^'+request+'-[1-9][0-9]*-[1-9][0-9]*$').test(name),'INVALID_BLOB_STORE');const dir=path.join(this.root,name),s=lstatSync(dir);
      check(s.isDirectory()&&!s.isSymbolicLink()&&realpathSync(dir)===dir,'INVALID_BLOB_STORE');
      for(const file of readdirSync(dir)){const value=lstatSync(path.join(dir,file));check(/^[a-f0-9]{64}(?:\.part)?$/.test(file)&&value.isFile()&&!value.isSymbolicLink(),'INVALID_BLOB_STORE');}
      folders.push(dir);
    }
    for(const dir of folders)rmSync(dir,{recursive:true});return folders.length;
  }
}
