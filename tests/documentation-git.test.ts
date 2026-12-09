import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync,writeFileSync,mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DocumentGit,type GitRun } from '../src/server/requests/document-git.js';
import { withRequestEffect } from '../src/server/requests/effects.js';
import { fingerprint } from '../src/server/requests/security.js';
import { requestFixture } from './support/request-fixture.js';

test('real Git changeset creates and updates only the manifest, recovers one branch and rejects hidden deletions',async t=>{
  const f=requestFixture(t),dir=mkdtempSync(path.join(tmpdir(),'doc-git-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const remote=path.join(dir,'remote.git'),work=path.join(dir,'seed'),bare=path.join(dir,'objects.git');
  const git=(args:string[],input?:Buffer,extra:NodeJS.ProcessEnv={})=>{
    const r=spawnSync('git',args,{input,env:{...process.env,GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_AUTHOR_NAME:'Synthetic',GIT_AUTHOR_EMAIL:'synthetic@office.invalid',GIT_COMMITTER_NAME:'Synthetic',GIT_COMMITTER_EMAIL:'synthetic@office.invalid',...extra},maxBuffer:5_000_000});
    assert.equal(r.status,0,r.stderr?.toString());return r.stdout;
  };
  git(['init','--bare',remote]);git(['init','-b','main',work]);mkdirSync(path.join(work,'pages'));mkdirSync(path.join(work,'sources'));
  writeFileSync(path.join(work,'pages','old.md'),'# Old\n');writeFileSync(path.join(work,'sources','source.md'),'# Read-only source\n');
  git(['-C',work,'add','.']);git(['-C',work,'commit','-m','Synthetic base']);git(['-C',work,'push',remote,'main']);
  f.binding.policy.publication='verified-git-target';f.binding.policy.documentation={version:1,target:'synthetic',allowed:['pages/'],protected:[],sources:['sources/'],reviewers:{writing:1,analysis:1,editing:1},maxFiles:32,maxFileBytes:1048576,maxTotalBytes:4194304};
  const runner:GitRun=async(args,input,extra)=>git(['--git-dir',bare,...args.map(a=>a==='https://forgejo.invalid/test/documents.git'?remote:a)],input,extra);
  const d=new DocumentGit(bare,{server:'https://forgejo.invalid/',repository:'test/documents',login:'controller',token:()=>''},runner);
  const base=await d.head('main'),texts=new Map<string,Buffer>();const content=(s:string)=>{const b=Buffer.from(s),hash=fingerprint(s);texts.set(hash,b);return {after:hash,bytes:b.length};};
  const files=[{path:'pages/new.md',operation:'create' as const,before:null,...content('# New 🧪\n')},{path:'pages/old.md',operation:'update' as const,before:fingerprint('# Old\n'),...content('# Updated\n')}];
  const id='00000000-0000-4000-8000-000000000001';let effects=0;
  const staged=await withRequestEffect(f.binding,()=>effects++,()=>d.stage(f.binding,id,1,base,'main',files,hash=>texts.get(hash)!,'writer'));
  assert.ok(effects>0);await d.verify(base,staged.sha,staged.files);
  assert.equal((await d.read(f.binding,base,'sources/source.md')).toString(),'# Read-only source\n');
  assert.equal((await d.entries(f.binding,base)).files.length,2);
  const replay=await d.stage(f.binding,id,1,base,'main',files,hash=>texts.get(hash)!,'writer');assert.equal(replay.sha,staged.sha);
  await assert.rejects(d.stage(f.binding,id,2,base,'main',[{...files[0],path:'sources/forbidden.md'}],hash=>texts.get(hash)!,'writer'),/FORBIDDEN/);
  await assert.rejects(d.stage(f.binding,id,2,base,'main',files,hash=>texts.get(hash)!,'writer'),/REQUEST_EFFECT_CONTEXT_REQUIRED/);
  const tree=git(['--git-dir',bare,'mktree'],Buffer.alloc(0)).toString().trim();const deletion=git(['--git-dir',bare,'commit-tree',tree,'-p',base,'-m','forbidden deletion']).toString().trim();
  await assert.rejects(d.verify(base,deletion,files),/UNSUPPORTED_DOCUMENT_CHANGE/);
});
