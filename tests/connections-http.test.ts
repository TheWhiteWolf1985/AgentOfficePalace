import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ctx } from '../src/server/office/context.js';
import { connectionsRoute, managedProviders } from '../src/server/http/routes/connections.js';
import { connections } from '../src/server/connections/store.js';
import { testOffice } from './support/managed-floor-office.js';


test('container controls require the same admin and origin checks and never forward arbitrary commands', async t => {
  const calls: unknown[][] = [];
  let admin = false;
  const controlContainer = async (...args: unknown[]) => {
    calls.push(args);
    if (args[0] === 'broken') throw Error('private Docker output');
    return 'stopped';
  };
  const ctx = { cfg: { trustProxy: false }, meOf: () => ({ admin }),
    floors: new Map([['one', { workers: { controlContainer } }]]) } as unknown as Ctx;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    void connectionsRoute.handle(ctx, { req, res, url, path: url.pathname, session: {} as any });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const post = (patch = {}, from = origin) => fetch(origin + '/api/connections', { method:'POST',
    headers: { Origin: from, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action:'container-control', floorId:'one', workerId:'alpha', operation:'stop',
      snapshot:'snapshot', interrupt:false, ...patch }) });
  assert.equal((await post()).status,403);
  admin = true;
  assert.equal((await post({},'https://elsewhere.invalid')).status,403);
  for(const patch of [{operation:'remove'},{operation:'exec'},{workerId:'*'},{interrupt:'yes'},{snapshot:null}])
    assert.equal((await post(patch)).status,400);
  assert.deepEqual(await (await post({floorId:'other'})).json(),{result:'changed'});
  assert.equal(calls.length,0);
  assert.deepEqual(await (await post()).json(),{result:'stopped'});
  assert.deepEqual(calls,[['alpha','stop','snapshot',false]]);
  assert.deepEqual(await (await post({workerId:'broken'})).json(),{result:'failed'});
});

test('central management offers only engines supported by the deployed runner', () => {
  const previous = process.env.AGENT_OFFICE_MANAGED_PROVIDERS;
  try {
    process.env.AGENT_OFFICE_MANAGED_PROVIDERS = 'codex';
    assert.deepEqual(managedProviders(['claude', 'codex', 'pi']), ['codex']);
    process.env.AGENT_OFFICE_MANAGED_PROVIDERS = 'unavailable';
    assert.deepEqual(managedProviders(['codex']), []);
    delete process.env.AGENT_OFFICE_MANAGED_PROVIDERS;
    assert.deepEqual(managedProviders(['claude', 'codex']), ['claude', 'codex']);
  } finally {
    if (previous === undefined) delete process.env.AGENT_OFFICE_MANAGED_PROVIDERS; else process.env.AGENT_OFFICE_MANAGED_PROVIDERS = previous;
  }
});

test('connection endpoints enforce admin and origin checks and never return stored credentials', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'connections-http-'));
  const previous = process.env.AGENT_OFFICE_CONNECTIONS_DIR;
  process.env.AGENT_OFFICE_CONNECTIONS_DIR = root;
  let admin = false;
  const ctx = { cfg: { trustProxy: false }, meOf: () => ({ admin }), floors: new Map() } as unknown as Ctx;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    void connectionsRoute.handle(ctx, { req, res, url, path: url.pathname, session: {} as any });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + (server.address() as any).port;
  try {
    assert.equal((await fetch(url + '/api/connections')).status, 403);
    admin = true;
    assert.equal((await fetch(url + '/api/connections', { method: 'POST', headers: { Origin: 'http://other.example.org', 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
    const store = connections();
    const s = store.putServer({ provider: 'forgejo', name: 'Local', url: 'http://forgejo.example.org' });
    store.putAccount({ serverId: s.id, name: 'Reader', token: 'private_test_token' });
    const response = await fetch(url + '/api/connections');
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(!text.includes('private_test_token'));
    assert.equal(JSON.parse(text).accounts[0].name, 'Reader');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previous === undefined) delete process.env.AGENT_OFFICE_CONNECTIONS_DIR; else process.env.AGENT_OFFICE_CONNECTIONS_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  }
});

test('only admins can use floor management and the agent settings entry point creates the same private floor', async t => {
  const f = await testOffice(t); f.seedGit();
  let admin = false;
  const ctx = { ...f.ctx, meOf: () => ({ admin }) } as Ctx;
  const service = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    void connectionsRoute.handle(ctx, { req, res, url, path: url.pathname, session: {} as any });
  });
  await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => { service.closeAllConnections(); service.close(() => resolve()); }));
  const origin = 'http://127.0.0.1:' + (service.address() as { port: number }).port;
  const endpoint = origin + '/api/connections';
  const post = (action: string, from = origin) => fetch(endpoint, { method: 'POST',
    headers: { Origin: from, 'Content-Type': 'application/json' }, body: JSON.stringify({ action, name: 'Ufficio test' }) });
  assert.equal((await fetch(endpoint + '?floor-management=1')).status, 403);
  for (const action of ['floor-create', 'floor-update', 'floor-delete', 'container-office']) assert.equal((await post(action)).status, 403);
  admin = true;
  assert.equal((await post('floor-create', 'https://other.example')).status, 403);
  assert.deepEqual(f.calls, []);
  assert.equal((await post('container-office')).status, 200);
  const response = await fetch(endpoint + '?floor-management=1');
  assert.equal(response.status, 200);
  const state = await response.json();
  assert.equal(state.floors[0].repo, 'uffici/Uff_test');
  assert.equal(f.repos.get(state.floors[0].repo)?.private, true);
  assert.deepEqual(Object.keys(state).sort(), ['configured', 'floors', 'organization', 'root']);
});
