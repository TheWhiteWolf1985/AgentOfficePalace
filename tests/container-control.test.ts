import test from 'node:test';
import assert from 'node:assert/strict';
import { containerSnapshot, eligible } from '../src/shared/container-control.js';
import { DockerWorkers } from '../src/server/workers/docker-lifecycle.js';
import type { WorkerContext, Worker } from '../src/server/workers/types.js';
import type { WorkerInfo, WorkerStatus } from '../src/shared/protocol.js';

function setup(status: WorkerStatus) {
  const calls:string[] = [];
  const info = { id:'alpha', name:'Alpha', runtime:'docker', kind:'agent', status, createdAt:1, workingSince:2 } as WorkerInfo;
  const worker = { info } as Worker;
  const ctx = { workers:new Map([[info.id,worker]]), closing:false, resume(id:string) {
    calls.push('resume:'+id);
    worker.pty = {} as Worker['pty'];
    info.paused=false;
  }} as unknown as WorkerContext;
  const docker = new DockerWorkers(ctx);
  docker.pause = async (id) => { calls.push('pause:'+id); info.paused=true; info.status='offline'; };
  return {calls,info,ctx,docker,worker};
}
test('batch cannot target a shell, native worker, missing worker or closing office',async()=>{
  const {docker,ctx,calls,info}=setup('idle');
  assert.equal(await docker.control('missing','stop','',true),'changed');
  info.kind='shell';
  assert.equal(await docker.control(info.id,'stop',containerSnapshot(info),true),'changed');
  info.kind='agent';info.runtime=undefined;
  assert.equal(await docker.control(info.id,'restart',containerSnapshot(info),true),'changed');
  info.runtime='docker';Object.assign(ctx,{closing:true});
  assert.equal(await docker.control(info.id,'stop',containerSnapshot(info),true),'busy');
  assert.deepEqual(calls,[]);
});
test('refuse busy or starting targets, even on a new turn with the same status',async()=>{
  for(const status of ['working','needs_input','starting'] as const){
    const {info,docker,calls}=setup(status);
    const snapshot=containerSnapshot(info);
    assert.equal(await docker.control(info.id,'stop',snapshot,false),'busy');
    if(status==='starting')assert.equal(await docker.control(info.id,'restart',snapshot,true),'busy');
    info.workingSince=3;
    assert.equal(await docker.control(info.id,'restart',snapshot,true),'changed');
    assert.deepEqual(calls,[]);
  }
});
test('restart leaves offline and paused agents off and start skips running agents',async()=>{
  for(const status of ['offline','exited','done'] as const){
    const {info,docker,calls}=setup(status);
    info.paused=status==='done';
    assert.equal(await docker.control(info.id,'restart',containerSnapshot(info),true),'unchanged');
    assert.equal(await docker.control(info.id,'start',containerSnapshot(info),false),'started');
    assert.deepEqual(calls,['resume:alpha']);
  }
  const {info,docker,calls}=setup('idle');
  assert.equal(await docker.control(info.id,'start',containerSnapshot(info),false),'unchanged');
  assert.deepEqual(calls,[]);
});
test('restart stops before starting and refuses a changed selection or missing PTY',async()=>{
  const {info,docker,calls,ctx}=setup('working');
  const snapshot=containerSnapshot(info);
  assert.equal(await docker.control(info.id,'restart',snapshot,true),'restarted');
  assert.deepEqual(calls,['pause:alpha','resume:alpha']);
  assert.equal(await docker.control(info.id,'restart',snapshot,true),'changed');
  const missing=setup('offline');
  missing.ctx.resume=()=>undefined;
  assert.equal(await missing.docker.control(info.id,'start',containerSnapshot(missing.info),false),'failed');
  info.status='done';
  docker.pause=async id=>{ctx.workers.delete(id);};
  assert.equal(await docker.control(info.id,'restart',containerSnapshot(info),false),'changed');
  assert.equal(calls.length,2);
});
test('stop only pauses, failed resume is not reported as success',async()=>{
  const {info,docker,ctx,calls}=setup('done');
  assert.equal(await docker.control(info.id,'stop',containerSnapshot(info),false),'stopped');
  ctx.resume=()=> 'Cannot start';
  assert.equal(await docker.control(info.id,'start',containerSnapshot(info),false),'failed');
  assert.deepEqual(calls,['pause:alpha']);
  assert.equal(eligible(info,'stop',false),false);
});
