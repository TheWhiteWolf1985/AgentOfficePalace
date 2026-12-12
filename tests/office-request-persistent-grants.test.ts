import assert from 'node:assert/strict';
import {test} from 'node:test';
import {RequestAuthority,machineGrant} from '../src/server/requests/security.js';
import {requestFixture} from './support/request-fixture.js';

test('explicit persistent machine grant survives time while retaining instance and contract checks',()=>{
  const g=machineGrant('instance','requester',['documents'],['discover','read'],100,true);
  assert.equal(g.grant.expires,null);
  const authority=new RequestAuthority('instance',()=>[g.grant],()=>100*365*86400000);
  const p=authority.authenticate(g.token,'instance','1');assert.equal(p.id,g.grant.id);
  assert.deepEqual(p.grant.actions,['discover','read']);assert.deepEqual(p.grant.offices,['documents']);
  assert.throws(()=>authority.authenticate(g.token,'another-instance','1'),/INSTANCE_MISMATCH/);
  assert.throws(()=>authority.authenticate(g.token,'instance','2'),/CONTRACT_INCOMPATIBLE/);
  assert.throws(()=>authority.allow(p,'other-office','read'),/NOT_FOUND/);
  assert.throws(()=>authority.allow(p,'documents','submit'),/NOT_FOUND/);
  g.grant.revoked=true;assert.throws(()=>authority.authenticate(g.token,'instance','1'),/UNAUTHORIZED/);
});

test('omitted or malformed expiration never becomes a persistent grant',()=>{
  const g=machineGrant('instance','requester',['documents'],['read'],100);
  const authority=new RequestAuthority('instance',()=>[g.grant],()=>200);
  for(const value of [undefined,0,-1,'never','',false,NaN,Infinity]){
    (g.grant as any).expires=value;assert.throws(()=>authority.authenticate(g.token,'instance','1'),/UNAUTHORIZED/);
  }
  assert.throws(()=>machineGrant('instance','requester',['documents'],['read'],100,'false' as any),/INVALID_GRANT/);
});

test('persistent grants do not enable permanent browser sessions',()=>{
  const g=machineGrant('instance','requester',['documents'],['read'],100,true);
  g.grant.browserAccount='browser-account';
  const authority=new RequestAuthority('instance',()=>[g.grant],()=>200);
  assert.throws(()=>authority.browser('browser-account'),/UNAUTHORIZED/);
  assert.throws(()=>authority.authenticate(g.token,'instance','1'),/UNAUTHORIZED/);
  g.grant.expires=300;assert.equal(authority.browser('browser-account').id,g.grant.id);
});

test('bounded grants still expire exactly at their deadline',()=>{
  const g=machineGrant('instance','requester',['documents'],['read'],100);let now=100;
  const authority=new RequestAuthority('instance',()=>[g.grant],()=>now);
  assert.equal(g.grant.expires,86400100);authority.authenticate(g.token,'instance','1');
  now=86400100;assert.throws(()=>authority.authenticate(g.token,'instance','1'),/UNAUTHORIZED/);
});

test('durable receipts and clarification retain live revocation with a persistent credential',async t=>{
  const f=requestFixture(t);f.alice.grant.expires=null;f.setNow(100*365*86400000);
  const receipt=await f.submit();const row=f.store.get(receipt.request)!;
  f.authority.receipt(row);f.authority.clarification(row,f.alice.grant.id);
  f.alice.grant.revoked=true;
  assert.throws(()=>f.authority.receipt(row),/UNAUTHORIZED/);
  assert.throws(()=>f.authority.clarification(row,f.alice.grant.id),/UNAUTHORIZED/);
  await assert.rejects(f.service.call('status',{office:'documents',request:row.id},f.caller),/UNAUTHORIZED/);
  assert.equal(f.provider.creates,0);
});

test('persistent lifetime cannot bypass mutation gates or request ownership',async t=>{
  const f=requestFixture(t,false);f.alice.grant.expires=null;
  await assert.rejects(f.submit(),/MUTATIONS_DISABLED/);
  const other=requestFixture(t);other.alice.grant.expires=null;other.bob.grant.expires=null;
  const r=await other.submit();
  await assert.rejects(other.service.call('status',{office:'documents',request:r.request},{...other.caller,token:other.bob.token}),/NOT_FOUND/);
});
