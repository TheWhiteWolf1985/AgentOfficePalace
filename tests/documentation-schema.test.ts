import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readdirSync} from 'node:fs';
import path from 'node:path';
import {RequestStore} from '../src/server/requests/store.js';
import {requestFixture} from './support/request-fixture.js';

test('schema1 upgrade makes an intact private backup and preserves receipt, key, effects and identity',async t=>{
  const f=requestFixture(t),receipt=await f.submit();f.store.db.prepare('UPDATE meta SET version=1').run();f.store.db.pragma('user_version=1');f.store.close();
  const read=new RequestStore(f.file,f.instance,true);assert.equal(read.db.pragma('user_version',{simple:true}),1);read.close();
  const upgraded=new RequestStore(f.file,f.instance);
  try{
  assert.equal(upgraded.db.pragma('user_version',{simple:true}),2);assert.equal(upgraded.get(receipt.request)?.requester,'alice');assert.equal(upgraded.effects(receipt.request).length,1);
  const backups=readdirSync(path.join(f.dir,'backups'));assert.equal(backups.length,1);
  const previous=new RequestStore(path.join(f.dir,'backups',backups[0]),f.instance,true);assert.equal(previous.db.pragma('user_version',{simple:true}),1);assert.equal(previous.get(receipt.request)?.id,receipt.request);previous.close();
  const reopen=new RequestStore(f.file,f.instance);reopen.close();assert.equal(readdirSync(path.join(f.dir,'backups')).length,1);
  }finally{upgraded.close();}
});
