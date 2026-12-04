import assert from 'node:assert/strict';
import { test } from 'node:test';
import { approvedPolicy, policyHash } from '../src/server/requests/policy.js';
import { LIMITS, text } from '../src/server/requests/contract.js';
import { requestFixture } from './support/request-fixture.js';

test('approved policy preserves a source longer than 17824 characters without changing request limits', async t => {
  const f=requestFixture(t,false),guidance='\r\n  '+ 'A'.repeat(24000)+'  \n';
  f.binding.policy.guidance=guidance;
  const p=approvedPolicy(f.binding);
  assert.equal(p.guidance,guidance);
  assert.equal(p.hash,policyHash(f.binding.policy));
  const offices=await f.service.call('offices',{},f.caller) as any;
  assert.equal(offices.offices[0].policy,p.hash);
  const result=await f.service.call('policy',{office:f.binding.id},f.caller) as any;
  assert.equal(result.policy.guidance,guidance);
  assert.equal(result.policy.hash,p.hash);
  assert.equal(LIMITS.maxText,16000);
  assert.throws(()=>text('a'.repeat(16001)),/INVALID_TEXT/);
  assert.equal(f.provider.creates,0);
});

test('policy byte limit accepts exact ASCII and Unicode boundaries and rejects one excess byte', t => {
  const f=requestFixture(t,false);
  for(const guidance of ['x'.repeat(LIMITS.policyBytes),'😀'.repeat(LIMITS.policyBytes/4)]) {
    f.binding.policy.guidance=guidance;
    assert.equal(Buffer.byteLength(guidance),LIMITS.policyBytes);
    assert.equal(approvedPolicy(f.binding).guidance,guidance);
    f.binding.policy.guidance+='x';
    assert.throws(()=>approvedPolicy(f.binding),/POLICY_GUIDANCE_LIMIT/);
  }
});

test('policy validation rejects malformed Unicode, controls and empty guidance', t => {
  const f=requestFixture(t,false);
  for(const guidance of ['\ud800','\udc00','valid\ud800text']) {
    f.binding.policy.guidance=guidance;
    assert.throws(()=>approvedPolicy(f.binding),/INVALID_POLICY_GUIDANCE/);
  }
  for(const guidance of ['', ' \r\n ', 'rules\u0001']) {
    f.binding.policy.guidance=guidance;
    assert.throws(()=>approvedPolicy(f.binding),/INVALID_TEXT/);
  }
});
