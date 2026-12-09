import assert from 'node:assert/strict';import {test} from 'node:test';import path from 'node:path';
import {forgejoRequestFixture} from './support/forgejo-request-fixture.js';import {requestFixture} from './support/request-fixture.js';
import {ForgejoFence} from '../src/server/requests/fence.js';
test('operator transfer fences every former documentation principal before advancing provider ownership',{
  skip:!process.env.AOP_REQUEST_TEST_FORGEJO_ADMIN,timeout:180_000},async t=>{
  const remote=await forgejoRequestFixture(),local=requestFixture(t);let next:ForgejoFence|undefined;
  try{
    const chief=await remote.createActor('chief'),editor=await remote.createActor('editor'),replacement=await remote.createActor('next-controller');
    for(const user of [chief,editor,replacement])await remote.api('/repos/'+remote.full+'/collaborators/'+user.login,'PUT',{permission:'write'},remote.ownerAuth);
    const identity={server:remote.server,repository:remote.full,login:remote.controller.login,token:()=>remote.controllerToken,ca:process.env.NODE_EXTRA_CA_CERTS};
    const former=new ForgejoFence(path.join(local.dir,'former.git'),identity,'former-instance',remote.repo.id,1);await former.provision();await remote.protectDocumentation(chief.login,[editor.login]);await former.claim();
    const token=await remote.token(replacement,['write:repository','write:issue']);next=new ForgejoFence(path.join(local.dir,'replacement.git'),{...identity,login:replacement.login,token:()=>token},'replacement-instance',remote.repo.id,2);
    await assert.rejects(next.claim(),/OWNER_/);
    await next.transfer(async old=>{
      assert.equal(old.instance,'former-instance');
      // This is explicit operator provisioning, not a requester/agent capability.
      for(const user of [remote.controller,chief,editor]){
        await remote.api('/repos/'+remote.full+'/collaborators/'+user.login,'DELETE',undefined,remote.ownerAuth);
        const oldAuth='Basic '+Buffer.from(user.login+':'+user.password).toString('base64');
        assert.equal((await remote.raw('/repos/'+remote.full,'GET',undefined,oldAuth)).ok,false);
      }
      assert.equal((await remote.raw('/repos/'+remote.full,'GET',undefined,'token '+remote.controllerToken)).ok,false);
      const protections=await remote.api('/repos/'+remote.full+'/branch_protections','GET',undefined,remote.ownerAuth),control=protections.find((p:any)=>p.rule_name==='aop-control'||p.branch_name==='aop-control');assert.ok(control);
      await remote.api('/repos/'+remote.full+'/branch_protections/'+encodeURIComponent(control.rule_name??control.branch_name),'PATCH',{enable_push:true,enable_push_whitelist:true,push_whitelist_usernames:[replacement.login],enable_merge_whitelist:true,merge_whitelist_usernames:[replacement.login],apply_to_admins:true},remote.ownerAuth);
    });
    await next.claim();await next.assert();await assert.rejects(former.assert());
  }finally{if(next)await next.release(true).catch(()=>{});await remote.cleanup();}
});
