import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { agentBadge } from '../src/client/features/workers/badge.js';
import { Worker } from '../src/client/world/character/worker.js';
import { bubbleFor } from '../src/client/world/character/worker-badges.js';
import type { WorkerInfo, WorkerStatus } from '../src/shared/protocol.js';
import { setLanguage } from '../src/shared/i18n.js';

const info = (extra: Partial<WorkerInfo> = {}) => ({ kind: 'agent', name: 'Byte', provider: 'codex', model: 'configured-model', status: 'idle', ...extra }) as WorkerInfo;

test('availability covers every worker state, paused containers and missing workspaces', () => {
  for (const status of ['starting', 'idle', 'working', 'needs_input', 'done', 'exited', 'offline'] as WorkerStatus[]) {
    assert.equal(agentBadge(info({ status }))!.available, status === 'idle' || status === 'done', status);
  }
  assert.equal(agentBadge(info({ paused: true }))!.available, false);
  assert.equal(agentBadge(info({ lost: { branch: 'here' } }))!.available, false);
  assert.equal(agentBadge(info({ kind: 'shell' })), undefined);
});

test('the badge uses the running model, then launch settings, then configured settings, without effort', () => {
  const worker = info({ effort: 'high', containerEngine: { model: 'launched-model' }, usage: { model: 'running-model' } as WorkerInfo['usage'] });
  assert.equal(agentBadge(worker)!.model, 'running-model');
  delete worker.usage;
  assert.equal(agentBadge(worker)!.model, 'launched-model');
  delete worker.containerEngine;
  assert.equal(agentBadge(worker)!.model, 'configured-model');
  assert.ok(agentBadge(info({ model: undefined }))!.model);
});

test('rendered overhead labels keep name, model and availability while ignoring prompts, meetings and PR text', t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const written: string[] = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => {
    const canvas = { width: 0, height: 0, getContext: () => context };
    const context = new Proxy({ canvas, font: '', measureText(text: string) {
      const size = Number(this.font.match(/(\d+)px/)?.[1] ?? 30);
      return { width: text.length * size * .55 };
    }, fillText: (text: string) => written.push(text) }, { get: (o, k) => k in o ? o[k as keyof typeof o] : () => {} });
    return canvas;
  } } });
  setLanguage('it');
  t.after(() => { setLanguage('en'); if (descriptor) Object.defineProperty(globalThis, 'document', descriptor); else Reflect.deleteProperty(globalThis, 'document'); });
  const worker = new Worker('Byte', '#112233');
  t.after(() => worker.dispose());
  const details = info({ model: 'gpt-6.1-terra' });
  worker.setAgentBadge(agentBadge(details));
  const sprites = () => worker.root.children.filter(c => c instanceof THREE.Sprite && c.visible) as THREE.Sprite[];
  assert.equal(sprites().length, 1, 'the single overhead card includes the name without a tag inside the avatar head');
  const original = sprites().at(-1)!;
  written.length = 0;
  worker.setTask({ name: 'PRIVATE_PROMPT_TITLE', summary: 'PRIVATE_CONTEXT '.repeat(100) });
  worker.setPr({ state: 'open', number: 54321 });
  assert.deepEqual(written, []);
  assert.equal(sprites().at(-1), original, 'prompt and PR updates do not recreate an unchanged identity texture');
  worker.setAgentBadge(agentBadge({ ...details, status: 'working' }));
  assert.ok(written.includes('gpt-6.1-terra'));
  assert.ok(written.includes('Non disponibile'));
  assert.ok(written.every(s => !/PRIVATE_|54321|High|Alto/.test(s)));
  const badge = sprites().at(-1)!;
  assert.ok(badge.scale.x < 2 && badge.scale.y < .9, 'identity remains compact regardless of prompt length');
  written.length = 0;
  worker.setName('Pixel');
  written.length = 0;
  worker.setAgentBadge(agentBadge({ ...details, name: 'Pixel', model: 'gpt-6.2-sol', status: 'done' }));
  assert.deepEqual(written, ['Disponibile', 'Pixel', 'gpt-6.2-sol']);
  written.length = 0;
  const station = bubbleFor('idle', false, { name: 'STATION_TITLE', summary: 'STATION_DESCRIPTION' }, undefined, false).draw()!;
  t.after(() => { station.material.map?.dispose(); station.material.dispose(); });
  assert.ok(written.includes('STATION_TITLE'));
  assert.ok(written.includes('STATION_DESCRIPTION'), 'non-agent station descriptions remain available');
});
