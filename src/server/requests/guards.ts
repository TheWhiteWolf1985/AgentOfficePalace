import path from 'node:path';
import { check } from './contract.js';

interface Managed { root:string; floor:string; directory:string; server:string; repository:string }
const managed=new Set<Managed>();
const normalized=(p:string)=>process.platform==='win32'?path.resolve(p).toLowerCase():path.resolve(p);
/** Installed before floors/queues start. A failed runtime leaves these restrictions in place. */
export function guardOffice(root:string,floor:string,directory:string,server:string,repository:string) {
  const row={root:normalized(root),floor,directory:normalized(directory),server:server.replace(/\/$/,''),repository:repository.toLowerCase()};
  managed.add(row);return ()=>managed.delete(row);
}
export function managedOffice(root:string,floor:string) {return [...managed].some(r=>r.root===normalized(root)&&r.floor===floor);}
export function controlledRequestsActive(){return managed.size>0;}
export function managedDirectory(directory:string) {
  const current=normalized(directory);
  return [...managed].some(r=>current===r.directory||current.startsWith(r.directory+path.sep));
}
export function requireLegacyDirectory(directory:string) {check(!managedDirectory(directory),'CONTROLLED_REQUEST_SERVICE_REQUIRED',403);}
export function requireLegacyOffice(root:string,floor:string) {check(!managedOffice(root,floor),'CONTROLLED_REQUEST_SERVICE_REQUIRED',403);}
/** Existing generic credential APIs cannot mutate a controlled provider repository. */
export function requireLegacyProvider(server:string,endpoint:string,method:string) {
  if(['GET','HEAD'].includes(method.toUpperCase()))return;
  const protectedRows=[...managed].filter(r=>new URL(r.server).origin===new URL(server).origin);
  if(!protectedRows.length)return;
  const pathname=decodeURIComponent(endpoint.split(/[?#]/,1)[0]);
  check(!pathname.includes('\\')&&!pathname.split('/').some(s=>s==='.'||s==='..')&&!/%(?:2f|5c|25|2e)/i.test(pathname),'CONTROLLED_REQUEST_SERVICE_REQUIRED',403);
  const match=/^\/repos\/([^/]+)\/([^/]+)(?:\/|$)/.exec(pathname);
  if(!match)return;
  const repository=(match[1]+'/'+match[2]).toLowerCase();
  check(!protectedRows.some(r=>r.repository===repository),'CONTROLLED_REQUEST_SERVICE_REQUIRED',403);
}
