import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { packDistribution } from '../scripts/pack-distribution.mjs';

test('Linux distribution packs only first-party output, pins metadata and never runs prepare', {skip:process.platform!=='linux'},async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'distribution-pack-'));t.after(()=>rm(root,{recursive:true,force:true}));
  for(const name of ['bin/office-ingress/node_modules/private','bin/node_modules/private','dist/public','dist/server','out'])
    await mkdir(path.join(root,name),{recursive:true});
  const pkg={name:'synthetic-office',version:'0.1.0',type:'module',files:['bin','dist'],scripts:{prepare:'node -e "process.exit(99)"'}};
  await writeFile(path.join(root,'package.json'),JSON.stringify(pkg));
  const lock={name:pkg.name,version:pkg.version,lockfileVersion:3,packages:{'':{name:pkg.name,version:pkg.version}}};
  await writeFile(path.join(root,'package-lock.json'),JSON.stringify(lock));
  for(const name of ['README.md','LICENSE','bin/agent-office.js','bin/office-ingress/server.mjs','dist/public/index.html','dist/server/cli.js'])
    await writeFile(path.join(root,name),'synthetic first-party content\n');
  for(const name of ['bin/office-ingress/node_modules/private/auth.json','bin/node_modules/private/auth.json'])
    await writeFile(path.join(root,name),'must never be packed');
  const archive=path.join(root,'out/office.tgz');await packDistribution(root,archive,'0.1.356');
  const files=execFileSync('tar',['-tzf',archive],{encoding:'utf8'}).split('\n');
  assert(files.includes('package/bin/office-ingress/server.mjs'));assert(files.includes('package/npm-shrinkwrap.json'));
  assert(!files.some(n=>n.includes('node_modules')||n.endsWith('auth.json')||n==='package/package-lock.json'));
  const packed=JSON.parse(execFileSync('tar',['-xOf',archive,'package/package.json'],{encoding:'utf8'}));
  const shrinkwrap=JSON.parse(execFileSync('tar',['-xOf',archive,'package/npm-shrinkwrap.json'],{encoding:'utf8'}));
  assert.equal(packed.version,'0.1.356');assert.equal(packed.scripts.prepare,undefined);
  assert.equal(shrinkwrap.version,'0.1.356');assert.equal(shrinkwrap.packages[''].version,'0.1.356');
  assert.deepEqual(JSON.parse(await readFile(path.join(root,'package.json'),'utf8')),pkg);
  assert.deepEqual(JSON.parse(await readFile(path.join(root,'package-lock.json'),'utf8')),lock);
});
