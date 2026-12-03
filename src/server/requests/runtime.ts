import { existsSync, lstatSync, readFileSync, mkdirSync, chmodSync } from 'node:fs';
import path from 'node:path';
import type { OfficeBinding } from './contract.js';
import { check, CLOSED_GATES } from './contract.js';
import { RequestAuthority, grantFile } from './security.js';
import { RequestStore } from './store.js';
import { RequestForgejo } from './forgejo.js';
import { OfficeRequests } from './service.js';
import { listenRequests } from './http.js';
import { officePackageSource } from '../office-package-export.js';

function privateFile(file:string) {
  check(path.isAbsolute(file),'INVALID_PRIVATE_FILE');const s=lstatSync(file);
  check(s.isFile()&&!s.isSymbolicLink()&&s.size<=262_144,'INVALID_PRIVATE_FILE');
  if(process.platform!=='win32')check((s.mode&0o077)===0,'INVALID_PRIVATE_FILE');
  return readFileSync(file,'utf8');
}
/** Opt-in only. Production mutations cannot be enabled by editing configuration booleans. */
export async function startRequestRuntime(dataDir:string, officeExists:(b:OfficeBinding)=>boolean) {
  const file=process.env.AGENT_OFFICE_REQUESTS_CONFIG;if(!file)return;
  const config=JSON.parse(privateFile(file));
  check(config.version===1&&config.mode==='read-only'&&typeof config.instance==='string'&&
    /^[a-f0-9-]{36}$/.test(config.instance)&&Array.isArray(config.offices),'INVALID_REQUEST_CONFIGURATION');
  const bindings=config.offices as OfficeBinding[];
  check(bindings.every(b=>officeExists(b)),'OFFICE_BINDING_NOT_CURRENT',409);
  const authority=new RequestAuthority(config.instance,()=>grantFile(config.grantsFile));
  const provider=new RequestForgejo(config.server,()=>privateFile(config.trackerTokenFile).trim());
  const ledger=path.join(dataDir,'requests','operations.sqlite3');
  const store=existsSync(ledger)?new RequestStore(ledger,config.instance,true):undefined;
  const directory=path.join(dataDir,'request-gateway');mkdirSync(directory,{recursive:true,mode:0o755});
  if(process.platform!=='win32')chmodSync(directory,0o755);
  try {
    const service=new OfficeRequests(config.instance,authority,bindings,provider,store,CLOSED_GATES,Date.now,officePackageSource());
    const socket=process.platform==='win32'?'\\\\.\\pipe\\aop-requests-'+config.instance:path.join(directory,'requests.sock');
    const server=await listenRequests(service,socket);
    return {stop:()=>{server.close();store?.close();},socket};
  }catch(e){store?.close();throw e;}
}
