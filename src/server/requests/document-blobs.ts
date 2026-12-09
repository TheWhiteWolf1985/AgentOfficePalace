import { closeSync, existsSync, fchmodSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync,rmSync,writeSync,unlinkSync,writeFileSync } from 'node:fs';
import path from 'node:path';
import { check, RequestError } from './contract.js';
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
  /** Text-only writers need no filesystem, shell, base64 or client-side hash calculation.
   * One atomic draft journal contains both content and cursor; retries cannot duplicate text. */
  writeText(request:string,revision:number,attempt:number,file:string,key:string,offset:number,content:string,final:boolean,limit:number){
    check(typeof key==='string'&&/^[A-Za-z0-9._:-]{1,100}$/.test(key)&&Number.isSafeInteger(offset)&&offset>=0&&typeof final==='boolean'&&
      typeof content==='string'&&Buffer.from(content,'utf8').toString('utf8')===content&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content)&&Buffer.byteLength(content)<=16000&&
      (content.length>0||final)&&Number.isSafeInteger(limit)&&limit>0&&limit<=CHANGE_LIMITS.fileBytes,'INVALID_DOCUMENT_TEXT');
    const dir=this.folder(request,revision,attempt),name=path.join(dir,fingerprint(file+'\0'+key)+'.draft');
    let draft:{version:number;file:string;key:string;chunks:{offset:number;content:string;final:boolean}[]}={version:1,file,key,chunks:[]};
    if(existsSync(name)){const s=lstatSync(name);check(s.isFile()&&!s.isSymbolicLink()&&s.size<=8_388_608,'INVALID_DOCUMENT_DRAFT');draft=JSON.parse(readFileSync(name,'utf8'));}
    check(draft.version===1&&draft.file===file&&draft.key===key&&Array.isArray(draft.chunks)&&draft.chunks.length<=512,'INVALID_DOCUMENT_DRAFT');
    let bytes=0,complete=false;
    for(const chunk of draft.chunks){check(chunk.offset===bytes&&typeof chunk.content==='string'&&Buffer.from(chunk.content).toString('utf8')===chunk.content&&Buffer.byteLength(chunk.content)<=16000&&typeof chunk.final==='boolean'&&!complete,'INVALID_DOCUMENT_DRAFT');bytes+=Buffer.byteLength(chunk.content);complete=chunk.final;}
    check(bytes<=limit,'DOCUMENT_FILE_LIMIT',409);
    const replay=draft.chunks.find(c=>c.offset===offset);
    if(replay)check(replay.content===content&&replay.final===final,'DOCUMENT_TEXT_CONFLICT',409);
    else{
      check(!complete&&offset===bytes&&draft.chunks.length<512,'DOCUMENT_TEXT_OFFSET',409);check(bytes+Buffer.byteLength(content)<=limit,'DOCUMENT_FILE_LIMIT',409);
      draft.chunks.push({offset,content,final});bytes+=Buffer.byteLength(content);complete=final;
      const encoded=Buffer.from(JSON.stringify(draft)),temporary=name+'.tmp';
      if(existsSync(temporary)){const s=lstatSync(temporary);check(s.isFile()&&!s.isSymbolicLink()&&s.size<=8_388_608,'INVALID_DOCUMENT_DRAFT');unlinkSync(temporary);}
      let total=0,count=0;for(const folder of readdirSync(this.root)){const p=path.join(this.root,folder);check(lstatSync(p).isDirectory()&&!lstatSync(p).isSymbolicLink(),'INVALID_BLOB_STORE');for(const file of readdirSync(p)){const s=lstatSync(path.join(p,file));check(s.isFile()&&!s.isSymbolicLink(),'INVALID_BLOB_STORE');total+=s.size;count++;}}
      check(total+encoded.length<=67_108_864&&count<512,'DOCUMENT_BLOB_CAPACITY',503);
      const fd=openSync(temporary,'wx',0o600);try{writeFileSync(fd,encoded);fsyncSync(fd);}finally{closeSync(fd);}renameSync(temporary,name);
      if(process.platform!=='win32'){const fd=openSync(dir,'r');try{fsyncSync(fd);}finally{closeSync(fd);}}
    }
    if(!complete)return {key,path:file,received:bytes,complete:false};
    const value=Buffer.from(draft.chunks.map(c=>c.content).join('')),digest=fingerprint(value.toString('utf8'));
    for(let n=0;n<value.length||n===0;n+=CHANGE_LIMITS.chunkBytes)this.upload(request,revision,attempt,digest,value.length,n,value.subarray(n,n+CHANGE_LIMITS.chunkBytes).toString('base64'));
    return {key,path:file,received:bytes,bytes,digest,complete:true};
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
    let stat;try{stat=lstatSync(file);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')throw new RequestError('DOCUMENT_CONTENT_REQUIRED',409);throw error;}
    check(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=CHANGE_LIMITS.fileBytes,'INVALID_DOCUMENT_BLOB');
    const bytes=readFileSync(file);check(Buffer.from(bytes.toString('utf8')).equals(bytes)&&fingerprint(bytes.toString('utf8'))===hash,'DOCUMENT_BLOB_DIGEST_MISMATCH',409);return bytes;
  }
  /** Transfer buffers only: call after a durable rejection/reset or verified completion.
   * Committed content and review/publication proofs remain in Git and the ledger. */
  release(request:string){
    check(/^[a-f0-9-]{36}$/.test(request),'INVALID_BLOB_SCOPE');const folders:string[]=[];
    for(const name of readdirSync(this.root))if(name.startsWith(request+'-')){
      check(new RegExp('^'+request+'-[1-9][0-9]*-[1-9][0-9]*$').test(name),'INVALID_BLOB_STORE');const dir=path.join(this.root,name),s=lstatSync(dir);
      check(s.isDirectory()&&!s.isSymbolicLink()&&realpathSync(dir)===dir,'INVALID_BLOB_STORE');
      for(const file of readdirSync(dir)){const value=lstatSync(path.join(dir,file));check(/^[a-f0-9]{64}(?:\.part|\.draft(?:\.tmp)?)?$/.test(file)&&value.isFile()&&!value.isSymbolicLink(),'INVALID_BLOB_STORE');}
      folders.push(dir);
    }
    for(const dir of folders)rmSync(dir,{recursive:true});return folders.length;
  }
}
