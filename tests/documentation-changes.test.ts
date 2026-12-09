import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestFixture } from './support/request-fixture.js';
import { changeFiles,changeDigest,documentation,documentAllowed,verifiedChanges } from '../src/server/requests/changes.js';
import { approvedPolicy } from '../src/server/requests/policy.js';

test('documentation changes preserve explicit create/update scope and canonical manifest',t=>{
  const f=requestFixture(t);f.binding.policy.publication='verified-git-target';
  f.binding.policy.documentation={version:1,target:'synthetic',allowed:['pages/','indexes/'],protected:['pages/secrets/'],sources:['sources/'],reviewers:{writing:1,analysis:1,editing:1},maxFiles:32,maxFileBytes:1048576,maxTotalBytes:4194304};
  assert.ok(approvedPolicy(f.binding).hash);
  const files=changeFiles(f.binding,[{path:'pages/new.md',operation:'create',before:null,after:'a'.repeat(64),bytes:4},{path:'indexes/Home.md',operation:'update',before:'b'.repeat(64),after:'c'.repeat(64),bytes:8}]);
  assert.equal(files[0].path,'indexes/Home.md');
  assert.equal(verifiedChanges(f.binding,{version:1,base:'a'.repeat(40),sha:'b'.repeat(40),author:'writer',files,digest:changeDigest('a'.repeat(40),files)}).files.length,2);
  for(const path of ['pages/../secret.md','pages/x\\y.md','/pages/a.md','pages//a.md','pages/.git/config.md','pages/secrets/a.md','sources/a.md','pages/OFFICE_RULES.md'])
    assert.throws(()=>changeFiles(f.binding,[{path,operation:'create',before:null,after:'a'.repeat(64),bytes:4}]));
  assert.doesNotThrow(()=>documentAllowed(documentation(f.binding),'sources/source.md',false));
  for(const operation of ['delete','rename','copy'])assert.throws(()=>changeFiles(f.binding,[{path:'pages/a.md',operation:operation as any,before:null,after:'a'.repeat(64),bytes:4}]));
});

test('change limits and path ambiguity fail without silently modifying content',t=>{
  const f=requestFixture(t);f.binding.policy.publication='verified-git-target';
  f.binding.policy.documentation={version:1,target:'synthetic',allowed:['pages/'],protected:[],sources:[],reviewers:{writing:1,analysis:1,editing:1},maxFiles:2,maxFileBytes:8,maxTotalBytes:12};
  const one={path:'pages/a.md',operation:'create' as const,before:null,after:'a'.repeat(64),bytes:8};
  assert.throws(()=>changeFiles(f.binding,[one,{...one,path:'pages/A.md'}]),/DUPLICATE/);
  assert.throws(()=>changeFiles(f.binding,[one,{...one,path:'pages/b.md'}]),/BYTE_LIMIT/);
  assert.throws(()=>changeFiles(f.binding,[{...one,bytes:9}]),/INVALID_CHANGED_FILE/);
  assert.throws(()=>changeFiles(f.binding,[{...one,path:'pages/e\u0301.md'}]),/INVALID_DOCUMENT_PATH/);
  f.binding.policy.documentation.reviewers.analysis=0;assert.throws(()=>approvedPolicy(f.binding),/QUORUM/);
});
