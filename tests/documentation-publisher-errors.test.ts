import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodePublisherResponse} from '../src/server/requests/publisher.js';
import {RequestError} from '../src/server/requests/contract.js';

test('publisher returns actionable conflict and preservation failures without exposing arbitrary remote data',()=>{
  for(const code of ['TARGET_LOCAL_CONFLICT','TARGET_PENDING_CHANGED','TARGET_GIT_OPERATION_PENDING','TARGET_PENDING_LIMIT','TARGET_PRESERVATION_INCOMPLETE','TARGET_NOT_EXCLUSIVE','TARGET_DIVERGED','TARGET_DIRTY','PUBLISHER_BUSY'])
    assert.throws(()=>decodePublisherResponse(Buffer.from(JSON.stringify({ok:false,error:code,detail:'private /host/path token'})),1),
      (error:unknown)=>error instanceof RequestError&&error.code===code&&!!error.hint&&!error.message.includes('private /host/path token'));
});

test('unknown publisher failure and malformed or unsuccessful replies never turn into success or expose raw text',()=>{
  for(const raw of ['private token','{"ok":false,"error":"secret-value"}','null','{"ok":true,"result":{}}'])
    assert.throws(()=>decodePublisherResponse(Buffer.from(raw),1),error=>error instanceof RequestError&&!error.message.includes('secret-value')&&!error.message.includes('private token'));
  assert.deepEqual(decodePublisherResponse(Buffer.from('{"ok":true,"result":{"verified":true}}'),0),{verified:true});
});
