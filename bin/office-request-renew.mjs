#!/usr/bin/env node
/** Local operator renewal. No HTTP/MCP administration endpoint; scopes and identity never expand. */
import {readFileSync,lstatSync,openSync,writeFileSync,fsyncSync,closeSync,renameSync,unlinkSync,fchmodSync,fchownSync,realpathSync,existsSync} from 'node:fs';
import path from 'node:path';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';

const requireValue=(value,message)=>{if(!value)throw Error(message);};
function privateFile(file){requireValue(path.isAbsolute(file)&&realpathSync(file)===file,'Use an absolute, non-redirected private file');const s=lstatSync(file);
  requireValue(s.isFile()&&!s.isSymbolicLink()&&s.size<=262144&&(process.platform==='win32'||!(s.mode&0o077)),'Private file required');const raw=readFileSync(file,'utf8');return {stat:s,data:JSON.parse(raw),raw};}
export function renew(configFile,id,endpoint,output,now=Date.now()){
  const {data:config}=privateFile(configFile);requireValue(config.version===1&&typeof config.instance==='string'&&Array.isArray(config.offices),'Invalid configuration');
  const url=new URL(endpoint);requireValue(url.protocol==='https:'&&url.pathname==='/mcp'&&!url.username&&!url.password&&!url.search&&!url.hash,'Use the trusted HTTPS /mcp endpoint');
  const file=config.grantsFile,lock=file+'.renew-lock';let held;
  requireValue(typeof file==='string'&&path.isAbsolute(file)&&realpathSync(file)===file,'Invalid grant registry path');
  try{held=openSync(lock,'wx',0o600);}catch{throw Error('Grant administration is busy or requires operator recovery');}
  try{
  const {stat,data:grants,raw}=privateFile(file);requireValue(Array.isArray(grants)&&grants.length<=256,'Invalid grant registry');
  const matches=grants.filter(g=>g.id===id);requireValue(matches.length===1,'Unknown or ambiguous grant');const grant=matches[0];
  requireValue(!grant.revoked&&grant.instance===config.instance&&!grant.browserAccount&&Array.isArray(grant.offices)&&grant.offices.every(o=>config.offices.some(b=>b.id===o)),'Only an existing, unrevoked machine grant may be renewed');
  requireValue(grant.expires===null||typeof grant.expires==='number'&&Number.isFinite(grant.expires),'Invalid grant expiry');
  requireValue(path.isAbsolute(output)&&!existsSync(output)&&realpathSync(path.dirname(output))===path.dirname(output),'Use a new absolute output file');
  const parent=lstatSync(path.dirname(output));requireValue(parent.isDirectory()&&(process.platform==='win32'||!(parent.mode&0o077)),'Private output directory required');
  const permanent=grant.lifetime==='permanent';
  requireValue(permanent?grant.expires===null&&config.mode==='controlled'&&config.permanentMachineGrants===true:
    grant.lifetime===undefined&&(Number.isFinite(grant.expires)||grant.expires===null&&config.permanentMachineGrants===undefined&&config.auditSocket===undefined),'Invalid or disabled grant lifetime');
  const token=randomBytes(32).toString('base64url'),expires=grant.expires===null?null:now+86400000;
  const access={version:1,endpoint:url.href,instance:grant.instance,token,expires:expires===null?null:new Date(expires).toISOString(),
    ...(permanent?{lifetime:'permanent'}:{}),offices:grant.offices,actions:grant.actions};
  // Persist the recovery credential privately before replacing the hash. If the
  // registry update fails, no success is reported; the operator renews again.
  const out=openSync(output,'wx',0o600);try{writeFileSync(out,JSON.stringify(access)+'\n');fsyncSync(out);}finally{closeSync(out);}
  grant.hash=createHash('sha256').update(token).digest('hex');grant.expires=expires;
  const temporary=path.join(path.dirname(file),'.grant-renew-'+randomUUID());
  try{
    const fd=openSync(temporary,'wx',0o600);try{if(process.platform!=='win32')fchownSync(fd,stat.uid,stat.gid);fchmodSync(fd,0o600);writeFileSync(fd,JSON.stringify(grants)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
    requireValue(readFileSync(file,'utf8')===raw,'Grant registry changed; renewal not applied');renameSync(temporary,file);
    if(process.platform!=='win32'){const fd=openSync(path.dirname(file),'r');try{fsyncSync(fd);}finally{closeSync(fd);}}
  }finally{if(existsSync(temporary))unlinkSync(temporary);}
  return {id:grant.id,expires:access.expires,scopeUnchanged:true};
  }finally{closeSync(held);unlinkSync(lock);}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{requireValue(process.argv.length===6,'Usage: office-request-renew.mjs CONFIG GRANT_ID HTTPS_MCP_ENDPOINT NEW_PRIVATE_ACCESS_FILE');console.log(JSON.stringify(renew(...process.argv.slice(2))));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
