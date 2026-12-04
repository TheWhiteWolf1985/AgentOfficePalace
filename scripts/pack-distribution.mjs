import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

/** Pack first-party build output without walking pnpm's nested adapter installation. */
export async function packDistribution(root, output, version) {
  if (process.platform !== 'linux') throw Error('The Debian distribution must be packed on Linux');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Invalid distribution version');
  root = path.resolve(root); output = path.resolve(output);
  const temporary = await mkdtemp(path.join(tmpdir(), 'aop-pack-'));
  try {
    const stage = path.join(temporary, 'package'); await mkdir(stage);
    for (const name of ['bin', 'dist']) {
      await cp(path.join(root, name), path.join(stage, name), { recursive: true,
        filter: source => !path.relative(root, source).split(path.sep).some(p => p === 'node_modules' || p === '__pycache__') });
    }
    for (const name of ['README.md', 'LICENSE']) await cp(path.join(root, name), path.join(stage, name));
    const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
    pkg.version = version; delete pkg.scripts?.prepare;
    pkg.files = [...new Set([...(pkg.files ?? []), 'npm-shrinkwrap.json'])];
    lock.version = version;
    if (lock.packages?.['']) lock.packages[''].version = version;
    await writeFile(path.join(stage, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    await writeFile(path.join(stage, 'npm-shrinkwrap.json'), JSON.stringify(lock, null, 2) + '\n');
    const result = spawnSync('npm', ['pack', '--ignore-scripts', '--pack-destination', temporary], { cwd: stage, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error(`npm pack failed (${result.status})`);
    await mkdir(path.dirname(output), { recursive: true });
    await cp(path.join(temporary, `${pkg.name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`), output);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4) throw Error('Usage: pack-distribution.mjs OUTPUT VERSION');
  await packDistribution(fileURLToPath(new URL('..', import.meta.url)), process.argv[2], process.argv[3]);
}
