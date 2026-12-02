// Run with node --test tests/browser/managed-floors.mjs on a machine with Chrome.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

let vite, browser, cache;
before(async () => {
  cache = await mkdtemp(path.join(os.tmpdir(), 'office-floor-ui-'));
  vite = await createServer({ configFile: false, cacheDir: cache, logLevel: 'error',
    optimizeDeps: { noDiscovery: true }, server: { host: '127.0.0.1', port: 0, hmr: false } });
  await vite.listen();
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});
after(async () => {
  await browser?.close(); await vite?.close();
  if (cache) await rm(cache, { recursive: true, force: true });
});

async function open(t, existing = true, managed = true) {
  const page = await browser.newPage();
  t.after(() => page.close());
  const state = { configured: true, organization: 'uffici', root: '/projects', floors: existing
    ? [{ id: 'test', name: 'TEST', repo: 'uffici/Uff_test', dir: '/projects/test', version: '1', canDeleteRepo: managed }] : [] };
  const api = { posts: [], error: '', delayRead: undefined };
  await page.route('**/api/connections*', async route => {
    if (route.request().method() === 'GET') {
      if (api.delayRead) await api.delayRead();
      await route.fulfill({ json: state });
    } else {
      const data = route.request().postDataJSON(); api.posts.push(data);
      await route.fulfill(api.error ? { status: 400, json: { error: api.error } } : { json: { floorId: 'test' } });
    }
  });
  await page.route('**/api/office-packages/operations',route=>route.fulfill({json:[]}));
  await page.route('**/floor-panel', route => route.fulfill({ contentType: 'text/html',
    body: `<script type="module">
      import { floorManagementPanel } from '/src/client/ui/floor-management.ts';
      window.panel = floorManagementPanel('test'); document.body.append(panel.element); panel.load();
    </script><body></body>` }));
  await page.goto(vite.resolvedUrls.local[0] + 'floor-panel');
  const name = page.getByLabel('Floor name'), apply = page.getByRole('button', { name: 'Apply', exact: true });
  await name.waitFor();
  return { page, name, apply, api };
}

test('office ZIP download and package verification never provision an imported floor', async t => {
  const { page, name, api } = await open(t);
  let exports = 0, checks = 0, rejected = true;
  await page.route('**/api/office-packages/**', async route => {
    assert.equal(route.request().method(), 'POST');
    if(route.request().url().endsWith('/operations'))return route.fulfill({json:[]});
    if (route.request().url().includes('/export')) {
      exports++;
      await route.fulfill({ contentType: 'application/zip', body: Buffer.from('mock ZIP transport'), headers: { 'Content-Disposition': 'attachment; filename="office-test.zip"' } });
    } else {
      checks++; assert.equal(route.request().headers()['content-type'], 'application/zip');
      await route.fulfill(rejected ? { status: 400, json: { code: 'HASH_MISMATCH', error: 'Fingerprint SHA-256 non corrispondente' } }
        : { json: { valid: true, validationOnly: true, source: { version: '0.1.341' }, office: { name: 'Documenti', permanentAgents: 3 }, warnings: [] } });
    }
  });
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export office ZIP', exact: true }).click();
  assert.equal((await downloaded).suggestedFilename(), 'office-test.zip');
  assert.equal(exports, 1);
  await name.fill('Unsaved draft');
  await page.getByRole('button', { name: 'Export office ZIP', exact: true }).click();
  await page.getByText('Apply the office changes before exporting.', { exact: true }).waitFor();
  assert.equal(exports, 1);
  await page.getByLabel('Office package ZIP').setInputFiles({ name: 'office-test.zip', mimeType: 'application/zip', buffer: Buffer.from('mock ZIP transport') });
  await page.getByRole('button', { name: 'Verify office ZIP', exact: true }).click();
  await page.getByText('Fingerprint SHA-256 non corrispondente', { exact: true }).waitFor();
  rejected = false;
  await page.getByRole('button', { name: 'Verify office ZIP', exact: true }).click();
  await page.getByText(/Valid package · Documenti · 3/).waitFor();
  assert.equal(checks, 2); assert.deepEqual(api.posts, []);
});

test('import preview requires explicit confirmation, exposes editable conflicts and supports cleanup retry',async t=>{
  const {page,api}=await open(t);let started=0,recovered=0,operation;
  await page.route('**/api/office-packages/**',async route=>{
    const body=route.request().postDataJSON(),action=route.request().url().split('/').pop();
    if(action==='operations')return route.fulfill({json:operation?[operation]:[]});
    if(action==='preview')return route.fulfill({json:{packageSha256:'a'.repeat(64),confirmation:'preview',officeName:body.options?.officeName??'Documenti',
      repository:'uffici/Uff_Documenti_imp_test',workspace:'/projects/new/workspace',warnings:['Gli agenti restano in pausa'],
      agents:[{key:'agent-1',originalName:'Pixel',name:body.options?.agentNames?.['agent-1']??'Pixel · Documenti',role:'chief',deskId:'chief-desk',model:'gpt-6.1-terra',effort:'high',modelSource:'explicit',effortSource:'destination-default'}]}});
    if(action==='import'){started++;assert.equal(body.options.agentNames['agent-1'],'Capo Documenti');assert.equal(Buffer.from(body.packageBase64,'base64').toString(),'second package');
      operation={id:body.id,state:'cleanup-required',stage:'agent-1',officeName:'Documenti',remaining:['Repository da verificare']};return route.fulfill({status:202,json:operation});}
    if(action==='recover'){recovered++;operation={...operation,state:'rolled-back',remaining:[],message:'Risorse create rimosse'};return route.fulfill({status:202,json:operation});}
    throw Error('Unexpected import action '+action);
  });
  await page.getByLabel('Office package ZIP').setInputFiles({name:'office.zip',mimeType:'application/zip',buffer:Buffer.from('test transport')});
  await page.getByRole('button',{name:'Preview office import',exact:true}).click();
  await page.getByLabel('Imported agent name · Pixel').waitFor();assert.equal(started,0);
  const apply=page.getByRole('button',{name:'Import office in pause',exact:true});assert.equal(await apply.isDisabled(),false);
  await page.getByText('Configured on source',{exact:true}).waitFor();await page.getByText('Inherited from destination',{exact:true}).waitFor();
  await page.getByLabel('Office package ZIP').setInputFiles({name:'second.zip',mimeType:'application/zip',buffer:Buffer.from('second package')});
  assert.equal(await apply.isDisabled(),true);
  await page.getByRole('button',{name:'Preview office import',exact:true}).click();await page.getByLabel('Imported agent name · Pixel').waitFor();
  await page.getByLabel('Imported agent name · Pixel').fill('Capo Documenti');assert.equal(await apply.isDisabled(),true);
  await page.getByRole('button',{name:'Preview office import',exact:true}).click();await page.getByText('Review the preview, then confirm the import.',{exact:true}).waitFor();
  await apply.click();await page.getByRole('button',{name:'Retry import cleanup',exact:true}).click();
  await page.getByText('Risorse create rimosse',{exact:true}).waitFor();assert.equal(started,1);assert.equal(recovered,1);assert.deepEqual(api.posts,[]);
});

test('completion of a previous import preserves a second import draft and cancelled navigation',async t=>{
  const {page,api}=await open(t);let operation,phase='running';
  await page.route('**/api/office-packages/**',async route=>{
    const body=route.request().postDataJSON(),action=route.request().url().split('/').pop();
    if(action==='operations')return route.fulfill({json:operation?[{...operation,state:phase,...(phase==='completed'?{floorId:'import-new'}:{})}]:[]});
    if(action==='preview')return route.fulfill({json:{packageSha256:'a'.repeat(64),confirmation:'preview',officeName:body.options?.officeName??'Documenti',repository:'uffici/Uff_import',workspace:'/projects/new',warnings:[],
      agents:[{key:'agent-1',originalName:'Pixel',name:body.options?.agentNames?.['agent-1']??'Pixel',role:'operator',deskId:'desk-1',model:null,effort:null,modelSource:'destination-default',effortSource:'destination-default'}]}});
    if(action==='import'){operation={id:body.id,state:'running',stage:'cloning',officeName:'First imported office',remaining:[]};return route.fulfill({status:202,json:operation});}
    throw Error('Unexpected '+action);
  });
  const file=page.getByLabel('Office package ZIP'),preview=page.getByRole('button',{name:'Preview office import',exact:true}),apply=page.getByRole('button',{name:'Import office in pause',exact:true});
  await file.setInputFiles({name:'one.zip',mimeType:'application/zip',buffer:Buffer.from('first')});await preview.click();await page.getByLabel('Imported office name',{exact:true}).waitFor();await apply.click();
  await page.getByRole('button',{name:'Cancel import',exact:true}).waitFor();
  await file.setInputFiles({name:'two.zip',mimeType:'application/zip',buffer:Buffer.from('second')});await preview.click();await page.getByLabel('Imported office name',{exact:true}).waitFor();
  await page.getByLabel('Imported office name',{exact:true}).fill('Preserve second office');await page.getByLabel('Imported agent name · Pixel',{exact:true}).fill('Second Pixel');
  await preview.click();await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Import office in pause'&&!b.disabled));
  phase='completed';await page.getByRole('button',{name:'Cancel import',exact:true}).waitFor({state:'detached'});
  assert.equal(await page.getByLabel('Imported office name',{exact:true}).inputValue(),'Preserve second office');
  assert.equal(await page.getByLabel('Imported agent name · Pixel',{exact:true}).inputValue(),'Second Pixel');
  assert.equal(await file.evaluate(el=>el.files[0].name),'two.zip');assert.equal(await apply.isEnabled(),true);
  page.once('dialog',dialog=>dialog.dismiss());await page.getByLabel('Office floor',{exact:true}).selectOption('');
  assert.equal(await page.getByLabel('Office floor',{exact:true}).inputValue(),'test');assert.equal(await file.evaluate(el=>el.files[0].name),'two.zip');assert.deepEqual(api.posts,[]);
});

test('applying floor settings explicitly confirms discarding an import draft and supports cancel',async t=>{
  const {page,name,apply,api}=await open(t),file=page.getByLabel('Office package ZIP');
  await file.setInputFiles({name:'draft.zip',mimeType:'application/zip',buffer:Buffer.from('draft')});await name.fill('Renamed floor');
  page.once('dialog',dialog=>dialog.dismiss());await apply.click();assert.deepEqual(api.posts,[]);assert.equal(await file.evaluate(el=>el.files[0].name),'draft.zip');
  page.once('dialog',dialog=>dialog.accept());await apply.click();await page.getByText('Settings applied',{exact:true}).waitFor();
  assert.equal(api.posts.length,1);assert.equal(api.posts[0].name,'Renamed floor');assert.equal(await page.getByLabel('Office package ZIP').evaluate(el=>el.files.length),0);
});

test('failed Apply and failed reload leave the import draft functional until an approved render',async t=>{
  const {page,name,apply,api}=await open(t);let previews=0;
  await page.route('**/api/office-packages/preview',async route=>{
    previews++;const body=route.request().postDataJSON();return route.fulfill({json:{packageSha256:'a'.repeat(64),confirmation:'preview',officeName:body.options?.officeName??'Draft office',repository:'uffici/Uff_draft',workspace:'/projects/draft',agents:[],warnings:[]}});
  });
  const file=page.getByLabel('Office package ZIP'),preview=page.getByRole('button',{name:'Preview office import',exact:true});
  await file.setInputFiles({name:'keep.zip',mimeType:'application/zip',buffer:Buffer.from('draft')});await name.fill('Renamed');
  api.error='Save failed';page.once('dialog',dialog=>dialog.accept());await apply.click();await page.getByText('Save failed',{exact:true}).waitFor();
  await preview.click();await page.getByText('Apply the office changes before importing.',{exact:true}).waitFor();assert.equal(previews,0);
  api.error='';await page.route('**/api/connections*',route=>route.request().method()==='GET'?route.fulfill({status:503,json:{error:'Reload failed'}}):route.fulfill({json:{floorId:'test'}}));
  page.once('dialog',dialog=>dialog.accept());await apply.click();await page.getByText('Reload failed',{exact:true}).waitFor();
  await preview.click();await page.getByLabel('Imported office name',{exact:true}).waitFor();assert.equal(previews,1);
  assert.equal(await file.evaluate(el=>el.files[0].name),'keep.zip');
});

test('editing is explicit, cancellation keeps the draft and a failed Apply can be retried', async t => {
  const { page, name, apply, api } = await open(t);
  assert.ok(await apply.isDisabled());
  await name.fill('Documenti');
  assert.deepEqual(api.posts, []);
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByLabel('Office floor').selectOption('');
  assert.equal(await name.inputValue(), 'Documenti');
  api.error = 'Forgejo offline';
  await apply.click();
  await page.getByText('Forgejo offline', { exact: true }).waitFor();
  assert.equal(await name.inputValue(), 'Documenti');
  api.error = '';
  await apply.click(); await page.getByText('Settings applied', { exact: true }).waitFor();
  assert.equal(api.posts.length, 2);
  assert.deepEqual(api.posts[0], api.posts[1]);
  assert.equal(api.posts[0].version, '1');
  assert.equal(api.posts[0].action, 'floor-update');
});

test('a new floor defaults to private creation and sends only when Apply is pressed', async t => {
  const { page, name, apply, api } = await open(t, false);
  await name.fill('Ufficio documenti');
  assert.equal(await page.getByLabel('Remote repository').getAttribute('placeholder'), 'Uff_documenti');
  assert.equal(await page.getByLabel('Repository action').inputValue(), 'new');
  assert.deepEqual(api.posts, []);
  await apply.click(); await page.getByText('Settings applied', { exact: true }).waitFor();
  assert.deepEqual(api.posts, [{ action: 'floor-create', name: 'Ufficio documenti', repository: '', existing: false, workspace: '' }]);
});

test('deletion defaults to keep, needs an exact full name to delete, and respects cancel', async t => {
  const { page, api } = await open(t);
  await page.locator('summary').click();
  const mode = page.getByLabel('When removing this floor'), remove = page.getByRole('button', { name: 'Remove floor', exact: true });
  assert.equal(await mode.inputValue(), 'keep');
  page.once('dialog', dialog => dialog.dismiss()); await remove.click();
  assert.deepEqual(api.posts, []);
  await mode.selectOption('delete');
  const confirm = page.getByLabel('Type the full repository name to delete it');
  await confirm.fill('Uff_test'); assert.ok(await remove.isDisabled());
  await confirm.fill('uffici/Uff_test'); assert.ok(await remove.isEnabled());
  page.once('dialog', dialog => dialog.accept()); await remove.click();
  await page.getByText('Settings applied', { exact: true }).waitFor();
  assert.deepEqual(api.posts, [{ action: 'floor-delete', floorId: 'test', version: '1', deleteRemote: true, confirmation: 'uffici/Uff_test' }]);
});

test('an imported remote only offers keep and sends an explicit keep request', async t => {
  const { page, api } = await open(t, true, false);
  await page.locator('summary').click();
  const choices = page.getByLabel('When removing this floor').locator('option');
  assert.deepEqual(await choices.evaluateAll(options => options.map(o => o.value)), ['keep']);
  page.once('dialog', dialog => dialog.accept()); await page.getByRole('button', { name: 'Remove floor', exact: true }).click();
  await page.getByText('Settings applied', { exact: true }).waitFor();
  assert.equal(api.posts[0].deleteRemote, false);
});

test('a late refresh cannot discard text being edited', async t => {
  const { page, name, apply, api } = await open(t);
  let release, started;
  const pending = new Promise(resolve => { started = resolve; });
  api.delayRead = () => { started(); return new Promise(resolve => { release = resolve; }); };
  await page.evaluate(() => window.panel.load());
  await pending;
  await name.fill('Bozza in corso');
  const finished = page.waitForResponse(r => r.url().includes('floor-management=1'));
  release(); await (await finished).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await name.inputValue(), 'Bozza in corso');
  assert.ok(await apply.isEnabled());
});

test('agent management assigns existing agents explicitly and retries pending access', async t => {
  const page = await browser.newPage();
  t.after(()=>page.close());
  const id='aabbccddeeff';
  const worker={id,kind:'agent',provider:'codex',runtime:'docker',name:'Pixel',color:'#123456',
    deskId:'desk-1',status:'offline',paused:true,createdAt:1,createdBy:'QA',cols:80,rows:25,viewers:[],viewerIds:[]};
  const floor={id:'docs',name:'Documenti',workers:[worker],project:{agentProviders:['codex']}};
  const posts=[];
  await page.route('**/api/connections*',async route=>{
    if (route.request().method()==='GET') return route.fulfill({json:{floors:[floor],codexDocker:true,accounts:[],bindings:[],codexAccounts:{},forgeAccounts:{}}});
    const input=route.request().postDataJSON();
    if (input.action === 'codex-login' && input.operation === 'state') return route.fulfill({json:{state:'none',account:'signed-out'}});
    posts.push(input);
    if (input.action === 'container-create') return route.fulfill({status:201,json:{workerId:id}});
    const access=posts.length===1 ? {...input.assignment,status:'pending',error:'Forgejo offline'} :
      {...input.assignment,status:'ready',username:'aop-pixel',repository:'uffici/documenti'};
    return route.fulfill({json:{access}});
  });
  await page.route('**/roles-panel',r=>r.fulfill({contentType:'text/html',body:`<body><footer></footer><script type="module">
    import { agentManagementPanel } from '/src/client/ui/agent-management.ts';
    const panel=agentManagementPanel(document.querySelector('footer')); document.body.prepend(panel.element);
    </script></body>`}));
  await page.goto(vite.resolvedUrls.local[0]+'roles-panel');
  await page.getByRole('button',{name:'Edit properties'}).click();
  assert.equal(await page.getByLabel('Agent type').inputValue(),'');
  await page.getByLabel('Agent type').selectOption('permanent');
  await page.getByLabel('Office role').selectOption('supervisor');
  assert.deepEqual(posts,[]);
  await page.getByRole('button',{name:'Apply',exact:true}).click();
  await page.getByText(/Forgejo offline/).waitFor();
  await page.getByRole('button',{name:'Retry Forgejo access'}).click();
  await page.getByText('aop-pixel · uffici/documenti').waitFor();
  assert.equal(posts.length,2); assert.deepEqual(posts[0],posts[1]);
  assert.deepEqual(posts[0],{action:'agent-forge',workerId:id,floorId:'docs',assignment:{role:'supervisor',tenure:'permanent'}});
  await page.getByRole('button',{name:'Back to all agents'}).click();
  await page.getByRole('button',{name:'Create Codex agent'}).click();
  assert.equal(await page.getByLabel('Agent type').inputValue(),'permanent');
  await page.getByLabel('Agent type').selectOption('temporary');
  await page.getByLabel('Office role').selectOption('operator');
  await page.getByRole('button',{name:'Create Codex agent'}).click();
  await page.getByRole('button',{name:'Back to all agents'}).waitFor();
  await page.waitForFunction(()=>document.body.textContent.includes('Editable properties'));
  assert.equal(posts[2].action,'container-create');
  assert.deepEqual(posts[2].assignment,{tenure:'temporary',role:'operator'});
});

test('Apply reflects chief desk promotion and demotion without leaving a false unsaved draft', async t => {
  const page=await browser.newPage();t.after(()=>page.close());
  const worker={id:'aabbccddeeff',kind:'agent',provider:'codex',runtime:'docker',sharedCodexLogin:true,
    name:'Pixel',color:'#123456',deskId:'desk-1',status:'working'};
  let role='operator', posts=0;
  const view=()=>({floors:[{id:'docs',name:'Documenti',workers:[worker],project:{agentProviders:['codex']}}],
    codexDocker:false,accounts:[],bindings:[],forgeAccounts:{[worker.id]:{role,tenure:'temporary',status:'none'}}});
  await page.route('**/api/connections*',async route=>{
    if(route.request().method()==='GET')return route.fulfill({json:view()});
    const input=route.request().postDataJSON();
    assert.equal(input.action,'agent-forge');posts++;role=input.assignment.role;
    worker.deskId=role==='chief'?'chief-desk':'desk-1';
    return route.fulfill({json:{worker,access:{role,tenure:'temporary',status:'none'}}});
  });
  await page.route('**/chief-panel',r=>r.fulfill({contentType:'text/html',body:`<body><footer></footer><script type="module">
    import {agentManagementPanel} from '/src/client/ui/agent-management.ts';
    const p=agentManagementPanel(document.querySelector('footer'));document.body.prepend(p.element);window.panel=p;
    </script></body>`}));
  await page.goto(vite.resolvedUrls.local[0]+'chief-panel');
  await page.getByRole('button',{name:'Edit properties'}).click();
  for(const next of ['chief','operator']) {
    await page.getByLabel('Office role').selectOption(next);
    await page.getByRole('button',{name:'Apply',exact:true}).click();
    await page.getByText('Settings applied',{exact:true}).waitFor();
    assert.equal(await page.getByLabel('Desk',{exact:true}).inputValue(),next==='chief'?'chief-desk':'desk-1');
    assert.equal(await page.getByLabel('Desk',{exact:true}).isDisabled(),next==='chief');
    assert.equal(await page.evaluate(()=>window.panel.canDismiss()),true);
  }
  assert.equal(posts,2);
});
