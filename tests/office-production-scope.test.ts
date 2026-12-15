import { mkdtempSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestConfiguration } from '../src/server/requests/preflight.js';
import { policyHash } from '../src/server/requests/policy.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ForgejoProtection, type ScopedForgejoAudit } from '../src/server/requests/protection.js';
import { RequestForgejo } from '../src/server/requests/forgejo.js';
import { approvedPolicy } from '../src/server/requests/policy.js';
import { withRequestEffect } from '../src/server/requests/effects.js';
import { expectedPhaseLabels } from '../src/server/requests/phase-labels.js';
import { changeFiles,SOURCE_REGISTRY } from '../src/server/requests/changes.js';
import type { OfficeBinding, RequestRow } from '../src/server/requests/contract.js';

const server = 'https://office.example/';
const repository = 'offices/documents';
const instance = '22222222-2222-4222-8222-222222222222';
const request = '11111111-1111-4111-8111-111111111111';
const labels = {
  prefix: 'phase:', intake: 'phase:pending', writing: 'phase:writing', analysis: 'phase:analysis',
  editing: 'phase:editing', approval: 'phase:approval', publication: 'phase:publication', blocked: 'blocked',
};
const binding: OfficeBinding = {
  id: 'docs', name: 'Documentation', chief: 'chief-worker', provider: 'forgejo',
  repositoryId: 7, repository, server, owner: { instance, generation: 1 },
  policy: {
    id: 'test', revision: 1, guidance: 'Test policy.', approved: true, required: ['analysis', 'editing'],
    publication: 'verified-git-target', issueLabels: labels, documentation: {
      version: 1, target: 'fixture', allowed: ['docs/'], protected: [], sources: [],
      reviewers: { writing: 1, analysis: 1, editing: 1 }, maxFiles: 2, maxFileBytes: 1200, maxTotalBytes: 2400,
    },
  },
};
const repo = '/api/v1/repos/' + repository;
const protections = [
  { rule_name: 'main', enable_push: false, enable_merge_whitelist: true, apply_to_admins: true,
    merge_whitelist_usernames: ['chief'], required_approvals: 1, enable_approvals_whitelist: true,
    approvals_whitelist_username: ['chief'], dismiss_stale_approvals: true, block_on_rejected_reviews: true,
    block_on_outdated_branch: true },
  { rule_name: 'aop-control', enable_push: true, enable_push_whitelist: true, enable_merge_whitelist: true,
    apply_to_admins: true, push_whitelist_usernames: ['controller'], merge_whitelist_usernames: ['controller'] },
];

test('the only derived privilege is an existing registry update, never a requester file',()=>{
  const b=structuredClone(binding),p=b.policy.documentation!;
  p.validation={id:'fixture',digest:'1'.repeat(64)};
  p.sourceRegistry={format:'wiki-source-pages-v1',path:SOURCE_REGISTRY};
  const page={path:'docs/new.md',operation:'create' as const,before:null,after:'2'.repeat(64),bytes:120};
  const registry={path:SOURCE_REGISTRY,operation:'update' as const,before:'3'.repeat(64),after:'4'.repeat(64),bytes:400};
  assert.throws(()=>changeFiles(b,[page,registry]),/DOCUMENT_PATH_FORBIDDEN|CHANGESET_FILE_LIMIT/);
  assert.deepEqual(changeFiles(b,[page,registry],true).map(f=>f.path),[SOURCE_REGISTRY,'docs/new.md']);
  assert.throws(()=>changeFiles(b,[registry],true),/CHANGESET_FILE_LIMIT/);
  assert.throws(()=>changeFiles(b,[page,{...registry,path:'docs/credentials.json'}],true),/DOCUMENT_PATH_FORBIDDEN/);
  assert.throws(()=>changeFiles(b,[page,{...registry,operation:'create',before:null}],true),/INVALID_SOURCE_REGISTRY_CHANGE/);
});

test('shared organization uses a confined audit, still verifies all guardrails and refuses fallback', async () => {
  const seen: string[] = [];
  const metadata: Record<string, unknown> = {
    '/api/v1/user': { login: 'owner', is_admin: false },
    '/api/v1/orgs/offices': { id: 8 },
    '/api/v1/teams/9/members?limit=50': [{ login: 'owner' }],
    [repo]: { id: 7, private: true, owner: { login: 'offices' }, default_branch: 'main' },
    [repo + '/teams?limit=50']: [{ id: 9, name: 'Owners' }],
    [repo + '/collaborators?limit=50']: ['chief', 'controller', 'editor'].map(login => ({ login })),
    [repo + '/branch_protections']: protections,
  };
  for (const login of ['chief', 'controller', 'editor']) metadata[repo + '/collaborators/' + login + '/permission'] = { permission: 'write' };
  const audit: ScopedForgejoAudit = {
    async assertScope(value) { assert.equal(value.repositoryId, 7); assert.equal(value.repository, repository); },
    async read(endpoint) {
      seen.push(endpoint);
      assert(Object.hasOwn(metadata, endpoint), endpoint);
      return Response.json(metadata[endpoint]);
    },
  };
  const denyFallback = () => { throw Error('A shared organization cannot use the in-process token'); };
  const guard = new ForgejoProtection(server, denyFallback, 'controller', 'offices', denyFallback,
    { auditor: 'owner', owners: ['owner'] }, { chief: 'chief', editors: ['editor'] }, audit);
  assert.equal((await guard.assert(binding)).repositoryId, 7);
  assert(!seen.includes('/api/v1/user/repos?limit=2'));
  assert(seen.every(endpoint => !endpoint.includes('marketing')));
  metadata[repo + '/branch_protections'] = [{ ...protections[0], apply_to_admins: false }, protections[1]];
  await assert.rejects(guard.assert(binding), /UNSAFE_DOCUMENT_BRANCH_PROTECTION/);
  audit.assertScope = async () => { throw Error('WRONG_SCOPE'); };
  await assert.rejects(guard.assert(binding), /WRONG_SCOPE/);
});

function row(): RequestRow {
  const title = 'Fixture', body = '<!-- aop-request:' + request + ' -->';
  return {
    id: request, office: binding.id, requester: 'requester', assigned: [], revision: 1, sequence: 1,
    title, criteria: ['test'], clarifications: [], policyHash: 'policy-hash', receivedAt: 1,
    execution: 'awaiting-chief', attempt: 1, approvals: [],
    issue: { issueId: 70, number: 5, state: 'open', observedAt: 1, repositoryId: 7, server, marker: request,
      contentHash: createHash('sha256').update(JSON.stringify([title, body])).digest('hex') },
  };
}

test('phase uses only current trusted evidence and a rejected PR returns to redaction', () => {
  assert(approvedPolicy(binding).obligations.some(row => row.id === 'tracker-phase-labels'));
  const r = row();
  const expected = (name: string, extra?: string) => assert.deepEqual(expectedPhaseLabels(binding, r), extra ? [name, extra] : [name]);
  expected(labels.intake);
  r.acceptedBy = 'chief-worker';
  expected(labels.writing);
  const sha = 'a'.repeat(40);
  r.changes = { version: 1, base: 'b'.repeat(40), sha, digest: 'c'.repeat(64), files: [], author: 'w' };
  const writing = { stage: 'writing' as const, actor: 'w', revision: r.revision, policyHash: r.policyHash, sha, evidence: 'Test' };
  r.approvals.push({ ...writing, sha: '0'.repeat(40) });
  expected(labels.writing);
  r.approvals.push(writing);
  expected(labels.analysis);
  r.approvals.push({ ...writing, stage: 'analysis', actor: 'qa' });
  expected(labels.editing);
  r.pr = { id: 33, sha, state: 'open' };
  expected(labels.approval);
  r.pr.state = 'closed';
  expected(labels.writing);
  r.pr.state = 'merged';
  r.publication = { target: 'fixture', merge: 'd'.repeat(40), state: 'blocked' };
  expected(labels.publication, labels.blocked);
  r.issue!.state = 'closed';
  assert.deepEqual(expectedPhaseLabels(binding, r), []);
});

test('phase projection preserves unrelated labels, is idempotent and stops on a changed issue', async () => {
  const r = row(), palette = Object.values(labels).filter(name => name !== labels.prefix).map((name, i) => ({ id: i + 1, name }));
  palette.push({ id: 120, name: 'operator-tag' }, { id: 121, name: 'phase:wrong' });
  let live = palette.filter(label => [120, 121].includes(label.id)), puts = 0, approvals = 0;
  const issue = { id: 70, number: 5, state: 'open', title: r.title, body: '<!-- aop-request:' + request + ' -->' };
  const fake: typeof fetch = async (target, init) => {
    const url = new URL(String(target)), endpoint = url.pathname;
    if (endpoint === repo) return Response.json({ id: 7, private: true });
    if (endpoint === repo + '/labels') return Response.json(palette);
    if (endpoint === repo + '/issues/5') return Response.json({ ...issue, labels: live });
    assert.equal(endpoint, repo + '/issues/5/labels');
    assert.equal(init?.method, 'PUT');
    puts++;
    live = JSON.parse(String(init?.body)).labels.map((id: number) => palette.find(x => x.id === id));
    return Response.json(live);
  };
  const provider = new RequestForgejo(server, () => 'fixture', async () => { approvals++; }, fake);
  const project = () => withRequestEffect(binding, () => {}, () => provider.syncIssuePhase(binding, r));
  assert.equal(await project(), true);
  assert.deepEqual(live.map(label => label.name).sort(), [labels.intake, 'operator-tag'].sort());
  assert.equal(await project(), false);
  assert.equal(puts, 1);
  assert.equal(approvals, 1);
  issue.title = 'Externally changed';
  await assert.rejects(project(), /TRACKER_BINDING_MISMATCH/);
  assert.equal(puts, 1);
});

test('controlled preflight keeps approved bytes, reads history and fails closed before any side effect', t=>{
  const dir=mkdtempSync(join(tmpdir(),'office-policy-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'config.json'),history=join(dir,'history.json');
  const save=(dest:string,value:unknown)=>writeFileSync(dest,JSON.stringify(value),{mode:0o600});
  const office=structuredClone(binding);
  office.policy.revision=4;
  const previous={office:office.id,hash:policyHash(binding.policy),policy:binding.policy};
  save(history,[previous]);
  const config={version:1,mode:'controlled',instance,offices:[office],historicalPoliciesFile:history,
    auditTokenFile:join(dir,'not-used'), permanentMachineGrants:true};
  save(file,config);
  const bytes=readFileSync(file);
  const result=requestConfiguration(file);
  assert.equal(approvedPolicy(result.binding).hash,policyHash(office.policy));
  assert.deepEqual(result.historicalPolicies.get(previous.hash),previous.policy);
  assert.deepEqual(readFileSync(file),bytes);
  assert.deepEqual(readdirSync(dir).sort(),['config.json','history.json']);
  save(history,[{...previous,hash:'0'.repeat(64)}]);
  assert.throws(()=>requestConfiguration(file),/INVALID_HISTORICAL_POLICIES/);
  save(history,[previous]);
  for(const scope of [office.policy,office.policy.documentation!]){
    Object.assign(scope,{unsupported:true});
    save(file,config);
    assert.throws(()=>requestConfiguration(file),/UNKNOWN_FIELD/);
    Reflect.deleteProperty(scope,'unsupported');
  }
  save(file,{...config,auditSocket:{path:join(dir,'none.sock'),uid:65533},organizationAudit:true});
  assert.throws(()=>requestConfiguration(file),/INVALID_AUDIT_SOCKET|INVALID_REQUEST_AUDIT_CONFIGURATION/);
  office.policy.documentation!.validation={id:'synthetic',digest:'1'.repeat(64)};
  office.policy.documentation!.sourceRegistry={format:'wiki-source-pages-v1',path:SOURCE_REGISTRY};
  save(file,config);
  assert.throws(()=>requestConfiguration(file),/DOCUMENT_VALIDATION_NOT_CONFIGURED/);
});
