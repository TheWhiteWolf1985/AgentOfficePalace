import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { privateGit } from '../src/server/requests/fence.js';

test('private Git waits for all output even after the launcher exits', { skip: process.platform === 'win32' }, async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'office-git-pipe-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A helper still has the pipe open when its parent exits.
  writeFileSync(path.join(dir, 'git'), '#!/bin/sh\n(sleep 0.1; printf "%s" "lease.json") &\nexit 0\n', { mode: 0o700 });
  const old = process.env.PATH;
  process.env.PATH = dir + path.delimiter + old;
  try {
    const identity = { server: 'https://test.invalid', repository: 'test/docs', login: 'test', token: () => 'synthetic' };
    assert.equal(await privateGit(dir, identity, ['show']), 'lease.json');
    writeFileSync(path.join(dir, 'git'), '#!/bin/sh\n(sleep 0.1; head -c 65537 /dev/zero) &\nexit 0\n');
    await assert.rejects(privateGit(dir, identity, ['show']), /PROVIDER_GIT_REJECTED/);
  } finally { process.env.PATH = old; }
});
