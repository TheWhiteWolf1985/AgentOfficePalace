import { AsyncLocalStorage } from 'node:async_hooks';
import { check,type OfficeBinding } from './contract.js';

const effects=new AsyncLocalStorage<{binding:string;reauthorize:()=>void}>();
const identity=(b:OfficeBinding)=>b.server+'/'+b.repositoryId;
/** Trusted service boundary, not a requester argument or caller-supplied role. */
export function withRequestEffect<T>(binding:OfficeBinding,reauthorize:()=>void,run:()=>Promise<T>) {
  return effects.run({binding:identity(binding),reauthorize},async()=>{reauthorize();return run();});
}
/** Called immediately before every new provider write, after awaited ownership checks. */
export function authorizeRequestEffect(binding:OfficeBinding) {
  const current=effects.getStore();check(current&&current.binding===identity(binding),'REQUEST_EFFECT_CONTEXT_REQUIRED',403);current.reauthorize();
}
