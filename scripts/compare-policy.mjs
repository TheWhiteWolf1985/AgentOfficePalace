// Offline comparison only. Run with trusted release directories and a synthetic
// binding on stdin. Does not start Office, open a database or contact a provider.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

function verify(module, input) {
  const binding = structuredClone(input);
  const result = module.approvedPolicy(binding);
  if (!isDeepStrictEqual(binding, input) || !Object.entries(input.policy).every(
    ([key, value]) => Object.hasOwn(result, key) && isDeepStrictEqual(result[key], value))) {
    throw Error('POLICY_CHANGED');
  }
  if (!/^[0-9a-f]{64}$/.test(result.hash) || module.policyHash(input.policy) !== result.hash) {
    throw Error('INVALID_POLICY_HASH');
  }
  return result.hash;
}

async function compare() {
  const roots = process.argv.slice(2);
  if (roots.length !== 2) throw Error('USAGE_EXPECT_TWO_RELEASE_DIRECTORIES');
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const hashes = [];
  for (const root of roots) {
    const file = resolve(root, 'dist/server/server/requests/policy.js');
    hashes.push(verify(await import(pathToFileURL(file).href), input));
  }
  if (hashes[0] !== hashes[1]) throw Error('POLICY_HASH_CHANGED');
  return { policyAccepted: true, hashPreserved: true };
}

try {
  console.log(JSON.stringify(await compare()));
} catch (error) {
  // Avoid exposing policy contents, paths or stack traces to the caller.
  const allowed = ['UNKNOWN_FIELD', 'POLICY_CHANGED', 'INVALID_POLICY_HASH',
    'POLICY_HASH_CHANGED', 'USAGE_EXPECT_TWO_RELEASE_DIRECTORIES', 'ERR_MODULE_NOT_FOUND'];
  const code = error?.code ?? error?.message;
  console.error(JSON.stringify({ policyAccepted: false, code: allowed.includes(code) ? code : 'PREFLIGHT_FAILED' }));
  process.exitCode = 1;
}
