import test from 'node:test';
import assert from 'node:assert/strict';
import { requestFixture } from './support/request-fixture.js';

test('clarification capacity fails atomically while existing idempotent commands still replay',async t=>{
  const f=requestFixture(t),r=await f.submit();
  const command={office:'documents',request:r.request,text:'A clarification',sequence:1,key:'first-note'};
  await f.service.call('clarify',command,f.caller);
  f.store.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<99998)
    INSERT INTO commands SELECT 'fill',printf('%d',i),'fixture',?,100 FROM n`).run(r.request);
  const count=()=>f.store.db.prepare('SELECT count(*) n FROM commands').get()!.n;
  assert.equal(count(),100_000);const before=f.store.get(r.request)!;
  const effects=f.store.effects(r.request).length,events=f.store.db.prepare('SELECT count(*) n FROM events').get()!.n;
  await assert.rejects(f.service.call('clarify',{...command,key:'new-note',sequence:before.sequence},f.caller),/STORE_CAPACITY/);
  assert.equal(count(),100_000);assert.deepEqual(f.store.get(r.request),before);
  assert.equal(f.store.effects(r.request).length,effects);assert.equal(f.store.db.prepare('SELECT count(*) n FROM events').get()!.n,events);
  assert.equal((await f.service.call('clarify',command,f.caller)as any).replay,true);
  await assert.rejects(f.submit({key:'new-request'}),/STORE_CAPACITY/);
});

for(const later of ['delivered','hundred-notes'])test(`accepted clarification replays after ${later}, without new effects`,async t=>{
  const f=requestFixture(t),r=await f.submit();
  const command={office:'documents',request:r.request,text:'A clarification',sequence:1,key:'accepted-note'};
  await f.service.call('clarify',command,f.caller);
  const before=f.store.get(r.request)!;
  f.store.update(r.request,before.sequence,'later-state',row=>{
    if(later==='delivered')row.delivery={...f.artifact,observedAt:100};
    else row.clarifications=Array.from({length:100},()=>({by:'alice',text:'Note',at:100}));
  });
  const current=f.store.get(r.request),effects=f.store.effects(r.request).length;
  assert.equal((await f.service.call('clarify',command,f.caller)as any).replay,true);
  assert.deepEqual(f.store.get(r.request),current);assert.equal(f.store.effects(r.request).length,effects);
  await assert.rejects(f.service.call('clarify',{...command,key:'new-note',sequence:current!.sequence},f.caller),/CLARIFICATION_NOT_AVAILABLE/);
});
