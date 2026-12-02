import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/server/config.js';
import { startServer } from '../src/server/server.js';
import { OfficeImporter } from '../src/server/office-package-import.js';

test('HTTP health is available while import recovery is waiting for an external service',async t=>{
  const root=mkdtempSync(path.join(os.tmpdir(),'office-import-startup-'));
  const cfg=loadConfig(['--home',root,'--projects',path.join(root,'projects'),'--password','fixture-password-only','--no-open']);
  cfg.port=0;cfg.host='127.0.0.1';
  let release!:()=>void,started=false,finished=false;
  const held=new Promise<void>(r=>release=r);
  t.mock.method(OfficeImporter.prototype,'recover',async()=>{started=true;await held;finished=true;});
  let office:Awaited<ReturnType<typeof startServer>>|undefined;
  let timeout:ReturnType<typeof setTimeout>|undefined;
  t.after(()=>{release();clearTimeout(timeout);office?.shutdown();rmSync(root,{recursive:true,force:true});});
  office=await Promise.race([startServer(cfg,{publicDir:root}),new Promise<never>((_,reject)=>{timeout=setTimeout(()=>reject(Error('HTTP startup blocked on recovery')),15000);})]);
  clearTimeout(timeout);assert.equal(started,true);assert.equal(finished,false);
  const response=await fetch('http://127.0.0.1:'+(office.server.address() as any).port+'/api/health');
  assert.equal(response.status,200);assert.equal((await response.json() as any).ok,true);assert.equal(finished,false);
  release();await held;
});
