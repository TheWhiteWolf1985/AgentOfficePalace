/** Explicit isolated fixture provisioning. All credentials stay on VM112. */
import {writeFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {forgejoRequestFixture} from './forgejo-request-fixture.js';
const root=process.env.AOP_DOCUMENTATION_QA;
if(root!=='/var/lib/agent-office-palace/doc-qa-20261209'||!process.env.AOP_REQUEST_TEST_FORGEJO_ADMIN)throw Error('Explicit isolated test required');
const f=await forgejoRequestFixture();
for(const [file,value]of [['pages/old.md','# Original synthetic page\n'],['indexes/Home.md','# Index\n'],['sources/facts.md','# Synthetic facts\nAll examples are fictitious.\n']])
  await f.api('/repos/'+f.full+'/contents/'+file,'POST',{branch:'main',message:'Synthetic seed',content:Buffer.from(value).toString('base64')},f.ownerAuth);
const chief=await f.createActor('chief'),editor=await f.createActor('editor');
for(const user of [chief,editor])await f.api('/repos/'+f.full+'/collaborators/'+user.login,'PUT',{permission:'write'},f.ownerAuth);
const privateDir=path.join(root,'publisher-private');mkdirSync(privateDir,{mode:0o700});
const fixture={instance:randomUUID(),office:'documentation-qa',repositoryId:f.repo.id,repository:f.full,server:f.server,owner:f.owner,controller:f.controller,controllerToken:f.controllerToken,auditToken:f.auditToken,
  chief,editor,reader:{login:f.actors[0].login,token:f.actorTokens[0]},users:[f.owner,f.controller,f.replacement,...f.actors,chief,editor].map(a=>a.login)};
writeFileSync(path.join(privateDir,'fixture.json'),JSON.stringify(fixture),{mode:0o600});
console.log('Synthetic publisher repository and identities prepared; credentials retained only in private test namespace.');
