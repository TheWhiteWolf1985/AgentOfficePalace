import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ForgejoFence, privateGit } from '../src/server/requests/fence.js';
import { ForgejoProtection } from '../src/server/requests/protection.js';
import { forgejoRequestFixture } from './support/forgejo-request-fixture.js';
import { documentationPolicy } from '../src/server/requests/policy.js';

for(const kind of ['personal','organization'] as const)test('real Forgejo: provider CAS, cold clone, protections, revocation and ownership transfer / '+kind,{
  skip:!process.env.AOP_REQUEST_TEST_FORGEJO_ADMIN,timeout:120_000},async()=>{
  const f=await forgejoRequestFixture(kind),dir=mkdtempSync(path.join(tmpdir(),'office-fence-'));
  const instance='00000000-0000-4000-8000-000000000001';
  const identity={server:f.server,repository:f.full,login:f.controller.login,token:()=>f.controllerToken,ca:process.env.NODE_EXTRA_CA_CERTS};
  const binding={id:'documents',name:'Documents',chief:'chief',provider:'forgejo' as const,server:f.server,repositoryId:f.repo.id,
    repository:f.full,owner:{instance,generation:1},policy:documentationPolicy()};
  try {
    const one=new ForgejoFence(path.join(dir,'one'),identity,instance,f.repo.id,1);
    const two=new ForgejoFence(path.join(dir,'two'),identity,instance,f.repo.id,1);
    await one.provision();await f.protect(f.controller.login);
    await new ForgejoProtection(f.server,()=>f.auditToken,f.controller.login,f.organization??f.owner.login,undefined,f.organization?{auditor:f.owner.login,owners:[f.owner.login]}:undefined).assert(binding);
    const results=await Promise.allSettled([one.claim(),two.claim()]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1,JSON.stringify(results.map(r=>r.status==='fulfilled'?'claimed':String(r.reason))));
    const active=results[0].status==='fulfilled'?one:two;
    await active.assert();
    const clone=new ForgejoFence(path.join(dir,'cold-clone'),identity,instance,f.repo.id,1);
    await assert.rejects(clone.claim(),/OWNER_ACTIVE_OR_RECOVERY_REQUIRED/);
    await assert.rejects(active.release(false),/OWNER_HAS_UNCERTAIN_EFFECTS/);
    for(const token of f.actorTokens) {
      assert.equal((await f.raw('/repos/'+f.full,'GET',undefined,'token '+token)).status,200);
      assert.equal((await f.raw('/repos/'+f.full+'/issues','POST',{title:'denied'},'token '+token)).status,403);
      assert.equal((await f.raw('/repos/'+f.full+'/pulls','POST',{title:'denied',head:'main',base:'main'},'token '+token)).status,403);
    }
    await active.release(true);await clone.claim();await clone.assert();
    let newToken='';
    const nextIdentity={...identity,login:f.replacement.login,token:()=>newToken};
    // The operator fences the old principal before updating the generation; runtime cannot do this.
    newToken=await f.transfer();
    const next=new ForgejoFence(path.join(dir,'next'),nextIdentity,'00000000-0000-4000-8000-000000000002',f.repo.id,2);
    await next.transfer(async old=>{
      assert.equal(old.generation,1);
      const denied=await f.raw('/repos/'+f.full+'/issues','POST',{title:'denied'},'token '+f.controllerToken);assert(!denied.ok);
      await assert.rejects(privateGit(active.directory,identity,['push',active.remote,'HEAD:refs/heads/forbidden']));
    });
    await next.claim();await next.assert();await assert.rejects(clone.assert());
    await new ForgejoProtection(f.server,()=>f.auditToken,f.replacement.login,f.organization??f.owner.login,undefined,f.organization?{auditor:f.owner.login,owners:[f.owner.login]}:undefined).assert({...binding,owner:{instance:next.instance,generation:2}});
    await next.release(true);
  }finally{await f.cleanup();rmSync(dir,{recursive:true,force:true});}
});
