import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { RequestStore } from '../src/server/requests/store.js';
import { requestFixture } from './support/request-fixture.js';

for(const committed of [false,true])test('SIGKILL '+(committed?'after commit preserves receipt':'inside transaction rolls back without torn state'),async t=>{
  const f=requestFixture(t),receipt=await f.submit();
  const script="import { RequestStore } from './src/server/requests/store.ts';"+
    "const s=new RequestStore(process.argv[1],'test-instance');"+
    (committed?"s.update(process.argv[2],1,'changed',r=>{r.title='committed';});":
      "s.db.exec('BEGIN IMMEDIATE');s.db.prepare(\"UPDATE requests SET payload=json_set(payload,'$.title','uncommitted') WHERE id=?\").run(process.argv[2]);")+
    "process.stdout.write('READY\\n');setInterval(()=>{},1000);";
  const child=spawn(process.execPath,['--import','tsx','--input-type=module','-e',script,f.file,receipt.request],{cwd:process.cwd(),stdio:['ignore','pipe','pipe']});
  t.after(()=>{if(child.exitCode===null)child.kill('SIGKILL');});
  await new Promise<void>((resolve,reject)=>{
    let output='';const timer=setTimeout(()=>reject(Error('child not ready')),5000);
    child.stdout.on('data',chunk=>{output+=chunk;if(output.includes('READY')){clearTimeout(timer);resolve();}});
    child.once('error',e=>{clearTimeout(timer);reject(e);});child.once('exit',code=>{if(!output.includes('READY')){clearTimeout(timer);reject(Error('child exited '+code));}});
  });
  const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill('SIGKILL');await exited;
  const restored=new RequestStore(f.file,f.instance);assert.equal(restored.db.pragma('integrity_check',{simple:true}),'ok');
  assert.equal(restored.get(receipt.request)?.title,committed?'committed':'Synthetic document');assert.equal(restored.effects(receipt.request).length,1);restored.close();
});
