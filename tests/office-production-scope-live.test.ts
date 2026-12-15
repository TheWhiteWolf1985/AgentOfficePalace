import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { ForgejoAuditSocket } from '../src/server/requests/audit-socket.js';
import { ForgejoProtection } from '../src/server/requests/protection.js';
import { RequestForgejo } from '../src/server/requests/forgejo.js';
import { withRequestEffect } from '../src/server/requests/effects.js';
import { policyHash } from '../src/server/requests/policy.js';
import type { OfficeBinding, RequestRow } from '../src/server/requests/contract.js';

test('real shared Forgejo: isolated audit socket and durable phase projection', {
  skip: !process.env.AOP_LIVE_SCOPE, timeout: 55_000,
}, async () => {
  const c = JSON.parse(readFileSync(process.env.AOP_LIVE_SCOPE!, 'utf8'));
  assert.equal(c.isolated, true);
  assert.equal(c.server, 'https://127.0.0.1:53212/');
  assert.match(c.socket, /^\/run\/aop-r3-live-[^/]+\/audit\/forgejo\.sock$/);
  assert.notEqual(c.uid, process.getuid!());
  assert.throws(() => readFileSync(c.auditTokenFile), /EACCES/);
  const audit = new ForgejoAuditSocket(c.socket, c.uid);
  const b: OfficeBinding = {
    name: 'Documentation', id: 'docs', chief: 'chief-worker', provider: 'forgejo',
    server: c.server, repository: c.repository, repositoryId: c.repositoryId, owner: { instance: randomUUID(), generation: 1 },
    policy: {
      id: 'isolated-test', revision: 1, guidance: 'Synthetic phase policy.', approved: true, required: ['analysis', 'editing'],
      publication: 'verified-git-target',
      documentation: {
        version: 1, target: 'fixture', allowed: ['docs/'], protected: [], sources: [],
        reviewers: { writing: 1, analysis: 1, editing: 1 }, maxFiles: 2, maxFileBytes: 1200, maxTotalBytes: 2400,
      },
      issueLabels: {
        prefix: 'phase:', intake: 'phase:intake', writing: 'phase:writing', analysis: 'phase:analysis',
        editing: 'phase:editing', approval: 'phase:approval', publication: 'phase:publication', blocked: 'blocked',
      },
    },
  };
  const noToken = () => { throw Error('No unscoped token in Office'); };
  const guard = new ForgejoProtection(c.server, noToken, 'office-controller', c.owner, noToken,
    { auditor: 'office-owner', owners: ['office-owner'] }, { chief: 'office-chief', editors: ['office-editor'] }, audit);
  assert.equal((await guard.assert(b)).repositoryId, b.repositoryId);
  await assert.rejects(guard.assert({ ...b, repositoryId: b.repositoryId + 100 }), /UNSAFE_PROVIDER_AUDITOR/);
  for (const endpoint of [
    '/api/v1/user/repos?limit=2', '/api/v1/repos/' + c.marketing,
    '/api/v1/repos/' + c.marketing + '/branch_protections', '/api/v1/repos/' + c.repository + '/contents',
  ]) assert.equal((await audit.read(endpoint)).status, 404);
  const mutate = await new Promise<number>((resolve, reject) => {
    const req = request({ socketPath: c.socket, method: 'POST', path: '/api/v1/repos/' + c.repository + '/branch_protections' },
      result => { result.resume(); resolve(result.statusCode!); });
    req.on('error', reject).end();
  });
  assert.equal(mutate, 405);

  const provider = new RequestForgejo(c.server, () => c.token, async x => { await guard.assert(x); });
  const id = randomUUID(), title = 'Scoped synthetic note', policy = policyHash(b.policy);
  const issue = await withRequestEffect(b, () => {}, () => provider.createIssue(b, id, title, { criteria: ['test'], policyHash: policy }));
  const repo = '/api/v1/repos/' + c.repository;
  const tracker = async (endpoint: string, method = 'GET', body?: object) => {
    const res = await fetch(new URL(repo + endpoint, c.server), {
      method, headers: { Authorization: 'token ' + c.token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body), redirect: 'error',
    });
    assert(res.ok, method + ' ' + endpoint + ': HTTP ' + res.status);
    return res.json();
  };
  const readLabels = async () => (await tracker('/issues/' + issue.number)).labels.map((x: { name: string }) => x.name).sort();
  assert.deepEqual(await readLabels(), ['phase:intake']);
  const manual = (await tracker('/labels')).find((x: { name: string }) => x.name === 'manual-tag');
  await tracker('/issues/' + issue.number + '/labels', 'POST', { labels: [manual.id] });
  const row: RequestRow = {
    id, office: b.id, requester: 'requester', assigned: [], revision: 1, sequence: 1, title, criteria: ['test'],
    clarifications: [], receivedAt: Date.now(), policyHash: policy, execution: 'working', attempt: 1,
    issue, acceptedBy: b.chief, approvals: [],
  };
  const sync = () => withRequestEffect(b, () => {}, () => provider.syncIssuePhase(b, row));
  assert.equal(await sync(), true);
  assert.deepEqual(await readLabels(), ['manual-tag', 'phase:writing']);
  assert.equal(await sync(), false);
  const sha = 'a'.repeat(40);
  row.pr = { id: 33, sha, state: 'open' };
  await sync();
  assert.deepEqual(await readLabels(), ['manual-tag', 'phase:approval']);
  row.pr.state = 'closed';
  await sync();
  assert.deepEqual(await readLabels(), ['manual-tag', 'phase:writing']);
  row.pr.state = 'merged';
  row.publication = { target: 'fixture', merge: sha, state: 'blocked' };
  await sync();
  assert.deepEqual(await readLabels(), ['blocked', 'manual-tag', 'phase:publication']);
  row.publication.state = 'verified';
  await sync();
  assert.deepEqual(await readLabels(), ['manual-tag', 'phase:publication']);
});
