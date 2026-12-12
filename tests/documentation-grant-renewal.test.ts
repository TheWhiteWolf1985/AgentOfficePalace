import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync,writeFileSync,existsSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {renew} from '../bin/office-request-renew.mjs';
import {RequestAuthority,grantFile} from '../src/server/requests/security.js';
import {requestFixture} from './support/request-fixture.js';

test('rotating a persistent credential retains its identity, non-expiring mode and pending request authorization',async t=>{
  const f=requestFixture(t);f.alice.grant.expires=null;const received=await f.submit();
  const registry=path.join(f.dir,'grants.json'),config=path.join(f.dir,'configuration.json'),out=path.join(f.dir,'persistent-access.json');
  writeFileSync(registry,JSON.stringify(f.grants),{mode:0o600});writeFileSync(config,JSON.stringify({version:1,instance:f.instance,grantsFile:registry,offices:[f.binding]}),{mode:0o600});
  const result=renew(config,f.alice.grant.id,'https://office.invalid/mcp',out,100*365*86400000),access=JSON.parse(readFileSync(out,'utf8'));
  assert.equal(result.expires,null);assert.equal(access.expires,null);assert.equal(result.id,f.alice.grant.id);
  const authority=new RequestAuthority(f.instance,()=>grantFile(registry),()=>200*365*86400000);
  authority.authenticate(access.token,f.instance,'1');authority.receipt(f.store.get(received.request)!);
  assert.throws(()=>authority.authenticate(f.alice.token,f.instance,'1'),/UNAUTHORIZED/);
  assert.deepEqual(grantFile(registry)[1],f.bob.grant);
});

test('operator renewal keeps pending request identity and scopes while replacing only the credential and expiry',async t=>{
  const f=requestFixture(t),received=await f.submit(),registry=path.join(f.dir,'grants.json'),config=path.join(f.dir,'configuration.json'),out=path.join(f.dir,'access.json');
  writeFileSync(registry,JSON.stringify(f.grants),{mode:0o600});writeFileSync(config,JSON.stringify({version:1,instance:f.instance,grantsFile:registry,offices:[f.binding]}),{mode:0o600});
  let now=86400200;const authority=new RequestAuthority(f.instance,()=>grantFile(registry),()=>now);
  assert.throws(()=>authority.authenticate(f.alice.token,f.instance,'1'),/UNAUTHORIZED/);
  const result=renew(config,f.alice.grant.id,'https://office.invalid/mcp',out,now),access=JSON.parse(readFileSync(out,'utf8'));
  assert.equal(result.scopeUnchanged,true);assert.equal(result.id,f.alice.grant.id);assert.equal(access.token.length,43);
  const principal=authority.authenticate(access.token,f.instance,'1');assert.equal(principal.id,f.alice.grant.id);assert.deepEqual(principal.grant.actions,f.alice.grant.actions);assert.deepEqual(principal.grant.offices,f.alice.grant.offices);
  authority.receipt(f.store.get(received.request)!);assert.throws(()=>authority.authenticate(f.alice.token,f.instance,'1'),/UNAUTHORIZED/);
  assert.deepEqual(grantFile(registry)[1],f.bob.grant);assert.equal(existsSync(registry+'.renew-lock'),false);
  const grants=grantFile(registry);grants[0].revoked=true;writeFileSync(registry,JSON.stringify(grants));
  assert.throws(()=>renew(config,f.alice.grant.id,'https://office.invalid/mcp',path.join(f.dir,'denied.json'),now),/unrevoked/);assert.equal(existsSync(path.join(f.dir,'denied.json')),false);
  writeFileSync(registry+'.renew-lock','operator lock',{mode:0o600});assert.throws(()=>renew(config,f.alice.grant.id,'https://office.invalid/mcp',path.join(f.dir,'busy.json'),now),/busy/);unlinkSync(registry+'.renew-lock');
});
