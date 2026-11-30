import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { Worker } from '../src/client/world/character/worker.js';

test('a model-only task card preserves the separate name and every original status chip', t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const written: string[] = [];
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => {
    const canvas = { width: 0, height: 0, getContext: () => context };
    const context = new Proxy({ canvas, font: '', measureText(text: string) {
      return { width: text.length * Number(this.font.match(/(\d+)px/)?.[1] ?? 30) * .55 };
    }, fillText: (text: string) => written.push(text) }, { get: (o, k) => k in o ? o[k as keyof typeof o] : () => {} });
    return canvas;
  } } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'document', descriptor); else Reflect.deleteProperty(globalThis, 'document'); });
  const worker = new Worker('Byte', '#112233');
  t.after(() => worker.dispose());
  assert.deepEqual(written, ['Byte']);
  worker.setTask({ name: 'Codex · gpt-6.1-terra', summary: '' });
  worker.setStatus('idle', false);
  const statuses = { starting: '⏳ STARTING', idle: '💬 READY', working: '⌨️ WORKING', needs_input: '🙋 NEEDS YOU', done: '✅ DONE', exited: '💤 ASLEEP', offline: '💤 ASLEEP' } as const;
  for (const [status, chip] of Object.entries(statuses)) {
    written.length = 0;
    worker.setStatus(status as keyof typeof statuses, false);
    assert.deepEqual(written, [chip, 'Codex · gpt-6.1-terra'], status);
    assert.equal(worker.root.children.filter(c => c instanceof THREE.Sprite && c.visible).length, 2);
  }
});
