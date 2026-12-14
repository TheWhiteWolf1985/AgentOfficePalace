import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { validSettings, type ValidatorSettings } from '../../shared/validators.js';
import { check } from './contract.js';
import { canonical, fingerprint } from './security.js';

function location(dataDir:string,office:string){
  check(/^[a-z0-9-]{1,40}$/.test(office),'INVALID_OFFICE');
  return path.join(dataDir,'validator-settings',office+'.json');
}
export function settings(dataDir:string,office:string){
  const file=location(dataDir,office);
  if(!existsSync(file))return undefined;
  const stat=lstatSync(file);
  check(stat.isFile()&&stat.size<=4096,'INVALID_VALIDATORS');
  const data=JSON.parse(readFileSync(file,'utf8'));
  check(validSettings(data),'INVALID_VALIDATORS');
  return data;
}
export const settingsDigest=(value?:ValidatorSettings)=>fingerprint(canonical(value??null));
export function saveSettings(dataDir:string,office:string,value:unknown,expected:string){
  check(validSettings(value),'INVALID_VALIDATORS');
  check(settingsDigest(settings(dataDir,office))===expected,'VALIDATORS_CHANGED',409);
  const file=location(dataDir,office),temp=file+'.'+randomUUID();
  mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  writeFileSync(temp,canonical(value),{mode:0o600,flag:'wx',flush:true});
  renameSync(temp,file);
}
