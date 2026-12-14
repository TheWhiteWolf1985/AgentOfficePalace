export const validators = {wiki:'Integrità e dipendenze',method:'Metodo e citazioni',documents:'Contratto delle pagine modificate'};
export type ValidatorId = keyof typeof validators;
export const validatorIds = Object.keys(validators) as ValidatorId[];
export type ValidatorPhase = 'analysis'|'editing'|'pr';
export interface ValidatorSettings {
  version: 1;
  backlinks: boolean;
  checks: Partial<Record<ValidatorId, { required:boolean; phase:ValidatorPhase }>>;
}
export function validSettings(s:unknown): s is ValidatorSettings {
  const shape=(obj:unknown,keys:string)=>!!obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).sort().join(' ')===keys;
  const v=s as ValidatorSettings;
  return shape(v,'backlinks checks version') && v.version===1 && typeof v.backlinks==='boolean' &&
    !!v.checks && typeof v.checks==='object'&&!Array.isArray(v.checks) &&
    Object.entries(v.checks).every(([key,c])=>Object.hasOwn(validators,key)&&shape(c,'phase required')&&
      typeof c.required==='boolean'&&['analysis','editing','pr'].includes(c.phase)) &&
    (!v.backlinks || v.checks.wiki?.required===true);
}
