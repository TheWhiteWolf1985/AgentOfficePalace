import assert from'node:assert/strict';import test from'node:test';import{mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync}from'node:fs';import{tmpdir}from'node:os';import path from'node:path';
import{prepareContainer}from'../src/server/workers/docker.js';import{guardOffice}from'../src/server/requests/guards.js';
test('controlled container preparation never reuses or clones an unrestricted workspace',async t=>{
 const root=mkdtempSync(path.join(tmpdir(),'controlled-ws-')),project=path.join(root,'project'),runtime=path.join(root,'runtime'),id='012345abcdef',old=path.join(runtime,'workers',id,'workspace');mkdirSync(project,{recursive:true});mkdirSync(old,{recursive:true});writeFileSync(path.join(project,'private.md'),'synthetic source secret');writeFileSync(path.join(old,'private.md'),'preserved legacy data');
 const prior=process.env.AGENT_OFFICE_CODEX_RUNTIME,socket=process.env.AGENT_OFFICE_DOCKER_SOCKET;process.env.AGENT_OFFICE_CODEX_RUNTIME=runtime;delete process.env.AGENT_OFFICE_DOCKER_SOCKET;
 const release=guardOffice(root,'synthetic',project,'https://forgejo.invalid/','synthetic/documents');
 t.after(()=>{release();if(prior===undefined)delete process.env.AGENT_OFFICE_CODEX_RUNTIME;else process.env.AGENT_OFFICE_CODEX_RUNTIME=prior;if(socket===undefined)delete process.env.AGENT_OFFICE_DOCKER_SOCKET;else process.env.AGENT_OFFICE_DOCKER_SOCKET=socket;rmSync(root,{recursive:true,force:true});});
 const call=()=>prepareContainer({id}as any,project,'synthetic-token',['--version']);await assert.rejects(call(),/Docker non disponibile/);
 const isolated=path.join(runtime,'workers',id,'controlled-workspace');assert.deepEqual(readdirSync(isolated),[]);assert.equal(readFileSync(path.join(old,'private.md'),'utf8'),'preserved legacy data');
 writeFileSync(path.join(isolated,'unexpected.md'),'unapproved');await assert.rejects(call(),/deve essere vuoto/);assert.equal(readFileSync(path.join(old,'private.md'),'utf8'),'preserved legacy data');
});
