import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Ctx } from '../src/server/office/context.js';
import { FloorRegistry } from '../src/server/floor-registry.js';
import { readPortableOffice, exportOfficePackage } from '../src/server/office-package-export.js';
import { createOfficePackage, validateOfficePackage, validatePortableOffice, readOfficeManifest, writeOfficeManifest, packageSha256 } from '../src/server/office-package-format.js';
import { readOfficeZip, writeOfficeZip, packageCrc32 } from '../src/server/office-package-zip.js';
import { officePackagesRoute } from '../src/server/http/routes/office-packages.js';
import { OFFICE_PACKAGE_MAX_BYTES, type PortableOffice } from '../src/shared/office-package.js';
import { agentAppearanceForId } from '../src/shared/agent-appearance.js';

const source = { version: '0.1.341', release: 'v0.1.341-rc.25', commit: 'b'.repeat(40) };
const stamp = '2026-12-01T10:00:00.000Z';
function definition(): PortableOffice {
  return { formatVersion: 1, office: { name: 'Documenti', palette: 0, wing: 0, labels: { 'desk-1': { text: 'Ricerca', color: '#118ab2' } } }, agents: [
    { key: 'agent-1', name: 'Pixel', role: 'chief', deskId: 'chief-desk', color: '#112233', appearance: { model: 'female', hairstyle: 'bun', colors: { skin: '#c29b79', bow: '#abcdef' } },
      engine: { provider: 'codex', model: { value: 'gpt-6.1-terra', source: 'explicit' }, effort: { value: null, source: 'destination-default' } }, initialInstructions: 'Leggi le fonti e riferisci.' },
  ] };
}
function fixture(t: { after(f: () => void): void }) {
  const root = mkdtempSync(path.join(tmpdir(), 'aop-package-')); t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = path.join(root, 'data'), work = path.join(root, 'work'); mkdirSync(data); mkdirSync(path.join(work, '.agent-office'), { recursive: true });
  const worker = { id: 'aaaaaaaaaaaa', name: 'Pixel', deskId: 'chief-desk', kind: 'agent', provider: 'codex', runtime: 'docker', paused: true, sharedCodexLogin: true,
    assignment: { tenure: 'permanent', role: 'chief' }, color: '#112233', sessionId: 'PRIVATE_SESSION', hookToken: 'PRIVATE_HOOK', containerEngine: { model: 'OLD_MODEL' }, prompt: 'Public initial instructions' };
  writeFileSync(path.join(work, '.agent-office/workers.json'), JSON.stringify([worker, { ...worker, id: 'cccccccccccc', name: 'Temporary', deskId: 'desk-1', assignment: { tenure: 'temporary', role: 'operator' } }]));
  writeFileSync(path.join(data, 'floors.json'), JSON.stringify([{ id: 'docs', name: 'Documenti', palette: 0, dir: work, repo: 'private/repo', addedBy: 'PRIVATE_OWNER', addedAt: 1 }]));
  new FloorRegistry(data).read();
  return { root, data, work, database: path.join(data, 'configuration.sqlite3') };
}
test('ZIP32 interoperable headers and CRC; manifest and payload roundtrip', () => {
  assert.equal(packageCrc32(Buffer.from('123456789')), 0xcbf43926);
  const expected = definition(), zip = createOfficePackage(expected, source, stamp), result = validateOfficePackage(zip);
  assert.deepEqual(result.office, expected); assert.deepEqual(result.report.source, source);
  assert.equal(result.report.validationOnly, true); assert.equal(result.report.office.permanentAgents, 1);
  assert.equal(result.report.warnings.length, 2); assert.match(result.report.warnings[0],/senza policy/); assert.equal(result.report.exportedAt, stamp);
  assert.deepEqual([...readOfficeZip(zip).keys()], ['manifest.xml', 'office.json']);
});
test('independent Python ZIP reader and DEFLATE writer interoperate with the package', () => {
  const zip = createOfficePackage(definition(), source, stamp);
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
    'import io,sys,zipfile,xml.etree.ElementTree as ET,json; raw=sys.stdin.buffer.read();z=zipfile.ZipFile(io.BytesIO(raw));assert z.testzip() is None;assert set(z.namelist())=={"manifest.xml","office.json"};ET.fromstring(z.read("manifest.xml"));json.loads(z.read("office.json"));out=io.BytesIO();w=zipfile.ZipFile(out,"w",compression=zipfile.ZIP_DEFLATED);[w.writestr(n,z.read(n)) for n in z.namelist()];w.close();sys.stdout.buffer.write(out.getvalue())'], { input: zip });
  assert.equal(result.status, 0, result.stderr?.toString());
  assert.deepEqual(validateOfficePackage(result.stdout).office, definition());
});
for (const missing of ['manifest.xml', 'office.json']) test('reject missing ' + missing, () => {
  const files = readOfficeZip(createOfficePackage(definition(), source)); files.delete(missing);
  assert.throws(() => validateOfficePackage(writeOfficeZip(files)));
});
test('valid ZIP with changed payload fails SHA-256 independently of CRC', () => {
  const files = readOfficeZip(createOfficePackage(definition(), source));
  files.set('office.json', Buffer.from(files.get('office.json')!.toString().replace('Pixel', 'Paxel')));
  assert.throws(() => validateOfficePackage(writeOfficeZip(files)), { code: 'HASH_MISMATCH' });
});
test('declared size mismatch is rejected', () => {
  const files = readOfficeZip(createOfficePackage(definition(), source));
  files.set('manifest.xml', Buffer.from(files.get('manifest.xml')!.toString().replace(/bytes="\d+"/, 'bytes="1"')));
  assert.throws(() => validateOfficePackage(writeOfficeZip(files)), { code: 'SIZE_MISMATCH' });
});
for (const name of ['extra.txt', '../office.json', '/office.json', 'OFFICE.JSON', 'folder/office.json']) test('reject unexpected archive entry ' + name, () => {
  const files = readOfficeZip(createOfficePackage(definition(), source)); files.set(name, files.get('office.json')!); files.delete('office.json');
  assert.throws(() => validateOfficePackage(writeOfficeZip(files)));
});
test('reject duplicate names and local/central disagreement', () => {
  const zip = createOfficePackage(definition(), source), files = readOfficeZip(zip);
  const repeat = writeOfficeZip(new Map([['manifest.xml', files.get('manifest.xml')!], ['manifest.xm1', files.get('manifest.xml')!]]));
  for (let at = repeat.indexOf('manifest.xm1'); at >= 0; at = repeat.indexOf('manifest.xm1', at + 1)) repeat.write('manifest.xml', at);
  assert.throws(() => validateOfficePackage(repeat));
  const broken = Buffer.from(zip); broken[30] ^= 1; assert.throws(() => validateOfficePackage(broken));
});
test('reject arbitrary truncations, corruption and oversized archives', () => {
  const zip = createOfficePackage(definition(), source);
  for (const cut of [0, 1, 21, 64, Math.floor(zip.length / 2), zip.length - 1]) assert.throws(() => validateOfficePackage(zip.subarray(0, cut)));
  const broken = Buffer.from(zip); broken[80] ^= 1; assert.throws(() => validateOfficePackage(broken));
  assert.throws(() => validateOfficePackage(Buffer.alloc(OFFICE_PACKAGE_MAX_BYTES + 1)));
});
for (const mutate of [
  (s: string) => '<!DOCTYPE x [<!ENTITY x SYSTEM "file:///etc/passwd">]>' + s,
  (s: string) => s.replace('office.json', '&x;'),
  (s: string) => s.replace('reader-format="1"', 'reader-format="99"'),
  (s: string) => s.replace('format-version="1"', 'format-version="2"'),
  (s: string) => s.replace('runtime="codex"', 'runtime="unknown"'),
  (s: string) => s.replace('commit="', 'version="0.1.1" commit="'),
  (s: string) => s.replace('</files>', '<file path="other"/></files>'),
  (s: string) => s + '<extra/>',
]) test('reject invalid, hostile or incompatible manifest: ' + mutate.toString().slice(0, 65), () => {
  const files = readOfficeZip(createOfficePackage(definition(), source)); files.set('manifest.xml', Buffer.from(mutate(files.get('manifest.xml')!.toString())));
  assert.throws(() => validateOfficePackage(writeOfficeZip(files)));
});
test('manifest accepts attribute ordering, rejects invalid metadata and invalid UTF-8', () => {
  const m = { source, exportedAt: stamp, bytes: 42, sha256: 'a'.repeat(64) };
  assert.deepEqual(readOfficeManifest(Buffer.from(writeOfficeManifest(m).toString().replace('reader-format="1" layout="office-v1"', 'layout="office-v1" reader-format="1"'))), m);
  assert.throws(() => writeOfficeManifest({ ...m, source: { ...source, release: 'v0.1.999' } }));
  assert.throws(() => writeOfficeManifest({ ...m, exportedAt: 'bad-date' }));
  assert.throws(() => readOfficeManifest(Buffer.from([0xff, 0xfe, 0xfa])));
});
for (const mutate of [
  (d: any) => { d.office.workspace = '/secret'; }, (d: any) => { d.agents[0].password = 'secret'; },
  (d: any) => { d.agents[0].engine.model.value = 'invalid model'; }, (d: any) => { d.agents[0].engine.effort = { value: null, source: 'explicit' }; },
  (d: any) => { d.agents[0].role = 'administrator'; }, (d: any) => { d.agents[0].deskId = 'desk-1'; },
  (d: any) => { d.agents[0].appearance.colors.secret = '#ffffff'; }, (d: any) => { d.office.labels['../../file'] = { text: 'x', color: '#118ab2' }; },
  (d: any) => { d.agents.push({ ...structuredClone(d.agents[0]), key: 'agent-2' }); },
]) test('reject forbidden or invalid configuration: ' + mutate.toString().slice(0, 70), () => {
  const d = definition(); mutate(d); assert.throws(() => validatePortableOffice(d));
});
test('schema7 snapshot exports permanent definitions only, defaults are explicit and no state or bindings leak', t => {
  const f = fixture(t), before = readFileSync(f.database);
  const office = readPortableOffice(f.data, 'docs', { provider: 'codex', model: 'gpt-6.1-terra', effort: 'high' });
  assert.equal(office.agents.length, 1); assert.equal(office.agents[0].key, 'agent-1');
  assert.deepEqual(office.agents[0].engine.model, { value: 'gpt-6.1-terra', source: 'office-default' });
  const bytes = exportOfficePackage(f.data, 'docs', { provider: 'codex' }, source), result = validateOfficePackage(bytes);
  for (const secret of ['PRIVATE_SESSION', 'PRIVATE_HOOK', 'PRIVATE_OWNER', 'OLD_MODEL', 'aaaaaaaaaaaa', 'cccccccccccc', 'private/repo', f.work]) assert(!bytes.includes(Buffer.from(secret)), secret);
  assert.equal(result.office.agents[0].engine.model.source, 'destination-default');
  assert.equal(result.office.agents[0].initialInstructions, 'Public initial instructions');
  assert.deepEqual(readFileSync(f.database), before);
  assert.throws(() => readPortableOffice(f.data, 'missing', { provider: 'codex' }), { code: 'OFFICE_NOT_FOUND' });
});
test('unavailable storage is not created and unsupported schema fails without migration', t => {
  const f = fixture(t), absent = path.join(f.root, 'absent');
  assert.throws(() => readPortableOffice(absent, 'docs', { provider: 'codex' })); assert(!existsSync(absent));
  const db = new Database(f.database); db.pragma('user_version=99'); db.close();
  assert.throws(() => readPortableOffice(f.data, 'docs', { provider: 'codex' }), { code: 'STORAGE_INCOMPATIBLE' });
  const check = new Database(f.database); assert.equal(check.pragma('user_version', { simple: true }), 99); check.close();
});
test('portable labels share the application Unicode limit and reject silent normalization', t => {
  const f=fixture(t),db=new Database(f.database);
  try {db.prepare('UPDATE office_desks SET label_text=?,label_color=?,label_by=?,label_at=? WHERE office_id=? AND desk_id=?').run('🌲'.repeat(32),'#118ab2','fixture',1,'docs','desk-1');}finally{db.close();}
  const office=validateOfficePackage(exportOfficePackage(f.data,'docs',{provider:'codex'},source)).office;
  assert.equal(office.office.labels['desk-1'].text,'🌲'.repeat(32));
  for(const label of ['🌲'.repeat(33),' Ricerca  fonti ','','a\u007fb','a\u2028b']) {
    const payload=definition();payload.office.labels['desk-1'].text=label;
    assert.throws(()=>validatePortableOffice(payload),{code:'CONFIG_INVALID'});
  }
});
test('export materializes the resolved legacy appearance without exposing source identifiers', t => {
  const f=fixture(t),zip=exportOfficePackage(f.data,'docs',{provider:'codex'},source),a=validateOfficePackage(zip).office.agents[0];
  assert.deepEqual(a.appearance,agentAppearanceForId('aaaaaaaaaaaa'));
  assert.notDeepEqual(a.appearance,agentAppearanceForId('bbbbbbbbbbbb'));
  assert.equal(zip.includes(Buffer.from('aaaaaaaaaaaa')),false);
});
test('HTTP admin/origin/type gates; real export to validator and aborted requests preserve data and service', async t => {
  const f = fixture(t); let admin = false;
  const ctx = { prompts:{state:()=>({custom:{'issue.work':{text:'Scrivi {{title}}',by:'private-author',at:34}}})}, cfg: { dataDir: f.data, trustProxy: false }, meOf: () => ({ admin }), floors: new Map([['docs', { workers: { officeDefault: { provider: 'codex' } } }]]) } as unknown as Ctx;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost'); void officePackagesRoute.handle(ctx, { req, res, session: {}, url, path: url.pathname });
  }); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
  const send = (route: string, body?: Uint8Array, from = origin, content = 'application/zip') => fetch(origin + '/api/office-packages/' + route, { method: 'POST', headers: { Origin: from, 'Content-Type': content }, body: body as any });
  for(const action of ['preview','import','operations','cancel','recover']) {
    admin=false;assert.equal((await send(action,undefined,origin,'application/json')).status,403);
    admin=true;assert.equal((await send(action,undefined,'http://wrong.example','application/json')).status,403);
    assert.equal((await fetch(origin+'/api/office-packages/'+action)).status,405);
  }
  admin=false;
  assert.equal((await send('export?floor=docs')).status, 403); admin = true;
  assert.equal((await send('export?floor=docs', undefined, 'http://wrong.example')).status, 403);
  assert.equal((await fetch(origin + '/api/office-packages/export?floor=docs')).status, 405);
  assert.equal((await send('export?floor=missing')).status, 404);
  assert.equal((await send('validate', new Uint8Array(), origin, 'text/plain')).status, 415);
  const before = readFileSync(f.database), exported = await send('export?floor=docs'); assert.equal(exported.status, 200);
  const zip = new Uint8Array(await exported.arrayBuffer()); assert.equal((await send('validate', zip)).status, 200);
  const snapshot=validateOfficePackage(Buffer.from(zip)).office;
  const configured=structuredClone(snapshot);
  configured.profile!.validators={version:1,backlinks:true,checks:{wiki:{phase:'analysis',required:true}}};
  assert.deepEqual(validateOfficePackage(createOfficePackage(configured,source)).office.profile!.validators,configured.profile!.validators);
  for(const field of [{version:2},{command:'custom'},{checks:{unknown:{phase:'analysis',required:true}}},{checks:{}}]){
    const bad=structuredClone(configured);Object.assign(bad.profile!.validators!,field);
    assert.throws(()=>createOfficePackage(bad,source));
  }
  assert.deepEqual(snapshot.profile!.instance,{model:null,effort:null,templates:{'issue.work':'Scrivi {{title}}'}});
  for(const key of ['token','origin','login','server','target']){
    const bad=structuredClone(snapshot);Object.assign(bad.profile!.instance!,{[key]:'test'});
    assert.throws(()=>createOfficePackage(bad,source));
  }
  assert.equal((await send('validate', zip.slice(0, 70))).status, 400);
  assert.equal((await send('validate', new Uint8Array(OFFICE_PACKAGE_MAX_BYTES + 1))).status, 413);
  for (const length of [1, Math.floor(zip.length / 2)]) {
    await new Promise<void>(resolve => {
      const req = http.request(origin + '/api/office-packages/validate', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/zip', 'Content-Length': zip.length } });
      req.on('error', () => {}); req.on('close', resolve); req.write(zip.slice(0, length)); setTimeout(() => req.destroy(), 10);
    });
  }
  assert.equal((await send('validate', zip)).status, 200); assert.deepEqual(readFileSync(f.database), before);
});
