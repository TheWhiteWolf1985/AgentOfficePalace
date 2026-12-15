import assert from 'node:assert/strict';
import test, { before, after } from 'node:test';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

let vite, browser;
before(async () => {
  vite = await createServer({ configFile: false, logLevel: 'error', cacheDir: 'dist/cache-container-ui',
    optimizeDeps: { noDiscovery: true }, server: { host: '127.0.0.1', port: 0, hmr: false } });
  await vite.listen();
  browser = await chromium.launch({ channel: 'chrome' });
});
after(async () => { await browser?.close(); await vite?.close(); });

async function open(t, admin = true, lite = false, lang = 'en') {
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 } });
  page.setDefaultTimeout(8000);
  page.setDefaultNavigationTimeout(90000);
  t.after(() => page.close());
  const calls = [];
  const worker = (id, status, runtime='docker') => ({ id, name:id, createdAt:10, runtime, kind:'agent', status, sharedCodexLogin:true });
  const a = worker('Delta','done'), b = worker('Beta','working'), c = worker('Gamma','offline');
  const data = { admin, codexAccounts:{Delta:{active:{method:'chatgpt',email:'old@example.test'},configured:{method:'chatgpt',email:'new@example.test'}}}, accounts:[], servers:[], bindings:[], codexDocker:true,
    floors:[{id:'one',name:'First',workers:[a,b,c,worker('Host','idle',null)]},
      {id:'two',name:'Second',workers:[worker('Echo','idle'),worker('Boot','starting')]}] };
  await page.route('**/api/**', async route => {
    const req = route.request();
    if (!req.url().includes('/api/connections')) return route.fulfill({ json:{} });
    if (req.method()==='GET') return route.fulfill({ json:data });
    const body = req.postDataJSON();
    if(body.action==='codex-login') return route.fulfill({json:{state:'none'}});
    calls.push(body);
    const result = body.workerId==='Beta' ? 'failed' : {stop:'stopped',restart:'restarted',start:'started'}[body.operation];
    return route.fulfill({ json:{result} });
  });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/control-panel*',r=>r.fulfill({ contentType:'text/html', body:`<body><div id="modal-root"></div>
  <script type="module">
    import '/src/client/${lite?'lite':'style'}.css';
    import {store} from '/src/client/state/index.ts';
    import {openSettings} from '/src/client/ui/settings.ts';
    import {openLanguageSettings} from '/src/client/ui/language.ts';
    store.me = {...store.me,admin:${admin}};
    if (${lite}) openLanguageSettings();
    else openSettings({}, {view:'third',volume:1,needsYouSound:'off'},()=>{},()=>{},{},{},()=>{},undefined,'language');
  </script></body>` }));
  await page.goto(vite.resolvedUrls.local[0]+'control-panel?lang='+lang);
  try { await page.locator('.modal').first().waitFor(); } catch(e) { throw Error(errors.join(' | ')||e.message); }
  return {page,calls,errors};
}

test('management is separate, selection is scoped, interrupt is opt-in and results are per worker',async t=>{
  const {page,calls,errors}=await open(t);
  const tab=page.getByRole('tab',{name:'Container management'});
  await tab.click();
  const panel=page.locator('.container-management');
  await panel.getByText('Delta',{exact:true}).waitFor();
  assert.equal(await panel.getByText('Host',{exact:true}).count(),0);
  await panel.getByRole('combobox').selectOption('one');
  await panel.getByLabel('Select all visible').check();
  assert.equal(await panel.getByLabel('Beta').isDisabled(),true);
  for (const name of ['Start (1)','Stop (1)','Restart (1)']) assert.ok(await panel.getByRole('button',{name,exact:true}).isEnabled());
  await panel.getByRole('button',{name:'Restart (1)'}).click();
  await page.keyboard.press('Escape');
  assert.equal(calls.length,0);
  await panel.getByRole('button',{name:'Restart (1)'}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Restart'}).click();
  await panel.getByText('Commands accepted 1 / 1').waitFor();
  assert.deepEqual(calls.map(x=>[x.floorId,x.workerId,x.operation,x.interrupt]),[['one','Delta','restart',false]]);
  await panel.getByLabel('Include busy',{exact:false}).check();
  await panel.getByLabel('Select all visible').check();
  await panel.getByRole('button',{name:'Stop (2)'}).click();
  await page.getByText(/interrupt active turns/).waitFor();
  await page.getByRole('alertdialog').getByRole('button',{name:'Stop'}).click();
  await panel.getByText('Commands accepted 1 / 2').waitFor();
  assert.deepEqual(calls.slice(1).map(x=>[x.workerId,x.interrupt]),[['Delta',false],['Beta',true]]);
  assert.ok(calls.every(x=>x.action==='container-control'));
  assert.ok(await panel.getByText('Failed',{exact:true}).isVisible());
  await panel.getByLabel('Select all visible').check();
  await panel.getByRole('combobox').selectOption('two');
  assert.ok(await panel.getByRole('button',{name:'Restart (0)'}).isDisabled());
  assert.ok(await panel.getByLabel('Boot').isDisabled());
  assert.deepEqual(errors,[]);
});

for(const lite of [false,true]) test('stable settings bounds on desktop and mobile, lite='+lite,async t=>{
  const {page,errors}=await open(t,true,lite);
  const dialog=page.locator('.modal').first();
  await page.waitForTimeout(300);
  for(const [width,height] of [[1550,900],[1024,680],[390,740]]){
    await page.setViewportSize({width,height});
    const box=await dialog.boundingBox();
    assert.ok(box.width<=width-32 && box.height<=height-32);
    for(const name of ['Agent management','Container management','Language']){
      await page.getByRole(lite?'button':'tab',{name,exact:true}).click();
      assert.deepEqual(await dialog.boundingBox(),box);
    }
  }
  assert.deepEqual(errors,[]);
});

test('operator cannot see management controls',async t=>{
  const {page}=await open(t,false);
  assert.equal(await page.getByRole('tab',{name:'Container management'}).count(),0);
});

test('Italian menu, account change and all-office start use only stopped containers',async t=>{
  const {page,calls,errors}=await open(t,true,false,'it');
  await page.getByRole('tab',{name:'Gestione container'}).click();
  const panel=page.locator('.container-management');
  await panel.getByText('Riavvia per applicare il nuovo account').waitFor();
  await panel.getByLabel('Seleziona tutti i visibili').check();
  await panel.getByRole('button',{name:'Riavvia (2)'}).waitFor();
  if (process.env.AOP_TEST_SCREENSHOT) await page.locator('.modal.settings').screenshot({path:process.env.AOP_TEST_SCREENSHOT, animations:'disabled'});
  await panel.getByRole('button',{name:'Avvia (1)'}).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Avvia'}).click();
  await panel.getByText('Comandi accettati 1 / 1').waitFor();
  assert.deepEqual(calls.map(x=>[x.workerId,x.operation]),[['Gamma','start']]);
  assert.deepEqual(errors,[]);
});
