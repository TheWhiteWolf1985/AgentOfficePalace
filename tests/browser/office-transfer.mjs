import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

let vite,browser,cache;
before(async()=>{
  cache=await mkdtemp(path.join(os.tmpdir(),'office-transfer-ui-'));
  vite=await createServer({configFile:false,cacheDir:cache,logLevel:'error',optimizeDeps:{noDiscovery:true},server:{host:'127.0.0.1',port:0,hmr:false}});
  await vite.listen();browser=await chromium.launch({channel:'chrome',headless:true});
});
after(async()=>{await browser?.close();await vite?.close();if(cache)await rm(cache,{recursive:true,force:true});});
const definition=(id)=>({id,name:id==='docs'?'Documents':'Marketing',repo:'offices/'+id,dir:'/projects/'+id,version:'1',canDeleteRepo:true});
async function open(t,floors=[definition('docs'),definition('marketing')]){
  const page=await browser.newPage();t.after(()=>page.close());
  const state={configured:true,organization:'offices',root:'/projects',floors};
  const calls={exports:[],validate:0,imports:0,posts:[],readError:'',writeError:'',exportError:'',validationError:'',recoveries:0,importBody:undefined,operation:undefined,phase:'running',hold:undefined};
  await page.route('**/api/connections*',route=>{
    if(route.request().method()==='GET')return route.fulfill(calls.readError?{status:503,json:{error:calls.readError}}:{json:state});
    calls.posts.push(route.request().postDataJSON());return route.fulfill(calls.writeError?{status:400,json:{error:calls.writeError}}:{json:{floorId:'docs'}});
  });
  await page.route('**/api/office-packages/**',async route=>{
    const url=new URL(route.request().url()),action=url.pathname.split('/').pop();
    if(action==='export'){
      calls.exports.push(url.searchParams.get('floor'));if(calls.hold)await calls.hold;
      return route.fulfill(calls.exportError?{status:409,json:{error:calls.exportError}}:{contentType:'application/zip',body:Buffer.from('exported-'+url.searchParams.get('floor'))});
    }
    if(action==='validate'){
      calls.validate++;if(calls.validationError)return route.fulfill({status:400,json:{error:calls.validationError}});return route.fulfill({json:{office:{name:'Imported',permanentAgents:1},source:{version:'0.1.356'},warnings:[]}});
    }
    const body=route.request().postDataJSON();
    if(action==='operations')return route.fulfill({json:calls.operation?[{...calls.operation,state:calls.phase,...(calls.phase==='completed'?{floorId:'import-new'}:{})}]:[]});
    if(action==='preview')return route.fulfill({json:{packageSha256:'a'.repeat(64),confirmation:'preview',officeName:body.options?.officeName??'Imported',repository:'offices/new',workspace:'/projects/new',warnings:[],
      agents:[{key:'agent-1',originalName:'Pixel',name:body.options?.agentNames?.['agent-1']??'Pixel',role:'operator',deskId:'desk-1',model:null,effort:null,modelSource:'destination-default',effortSource:'destination-default'}]}});
    if(action==='recover'){calls.recoveries++;calls.phase='rolled-back';return route.fulfill({status:202,json:{...calls.operation,state:calls.phase}});}
    if(action==='import'){calls.imports++;calls.importBody=body;calls.operation={id:body.id,state:'running',stage:'cloning',officeName:'Imported',remaining:[]};return route.fulfill({status:202,json:calls.operation});}
    throw Error('Unexpected '+action);
  });
  await page.route('**/transfer-panel',route=>route.fulfill({contentType:'text/html',body:`<body><script type="module">
    import {officePackagePanel} from '/src/client/ui/office-package.ts';
    import {floorManagementPanel} from '/src/client/ui/floor-management.ts';
    import {PANES} from '/src/client/ui/settings-panes.ts';
    window.menu=PANES;window.panel=officePackagePanel();window.floors=floorManagementPanel('docs');
    document.body.append(panel.element,floors.element);panel.load();floors.load();
  </script></body>`}));
  await page.goto(vite.resolvedUrls.local[0]+'transfer-panel');
  const importing=page.getByRole('region',{name:'Office import',exact:true});
  const exporting=page.getByRole('region',{name:'Office export',exact:true});
  await importing.getByRole('button',{name:'Preview office import',exact:true}).waitFor();
  await page.waitForFunction(()=>![...document.querySelectorAll('[role=status]')].some(p=>p.textContent==='Loading offices…'));
  return{page,calls,state,importing,exporting,picker:page.getByLabel('Office to export',{exact:true}),file:page.getByLabel('Office package ZIP',{exact:true}),exportButton:exporting.getByRole('button',{name:'Export',exact:true})};
}
test('dedicated menu and separate regions export only the independently selected office',async t=>{
  const f=await open(t);assert.equal(await f.page.evaluate(()=>menu.some(p=>p.id==='office-transfer'&&p.label==='Import/Export')),true);
  assert.equal(await f.exportButton.isVisible(),true);assert.equal(await f.exportButton.isDisabled(),true);
  assert.equal(await f.exporting.locator('input[type=file]').count(),0);
  assert.equal(await f.importing.getByRole('button',{name:'Export',exact:true}).count(),0);
  assert.equal(await f.page.getByLabel('Office floor',{exact:true}).inputValue(),'docs');
  await f.picker.selectOption('marketing');
  const download=f.page.waitForEvent('download');await f.exportButton.click();assert.equal((await download).suggestedFilename(),'office-marketing.zip');
  assert.deepEqual(f.calls.exports,['marketing']);assert.equal(f.calls.imports,0);
});
test('with no offices the export button stays visible and disabled while import remains available',async t=>{
  const f=await open(t,[]);assert.equal(await f.exportButton.isVisible(),true);assert.equal(await f.exportButton.isDisabled(),true);
  assert.equal(await f.picker.isDisabled(),true);await f.exporting.getByText('Create or import an office before exporting.',{exact:true}).waitFor();
  await f.file.setInputFiles({name:'one.zip',mimeType:'application/zip',buffer:Buffer.from('one')});
  await f.importing.getByRole('button',{name:'Preview office import',exact:true}).click();await f.page.getByLabel('Imported office name',{exact:true}).waitFor();
  assert.deepEqual(f.calls.exports,[]);assert.equal(f.calls.imports,0);
});
test('export errors retain the chosen office and can be retried without file selection',async t=>{
  const f=await open(t);await f.picker.selectOption('marketing');f.calls.exportError='Source changed';await f.exportButton.click();
  await f.exporting.getByText('Source changed',{exact:true}).waitFor();assert.equal(await f.picker.inputValue(),'marketing');
  f.calls.exportError='';const download=f.page.waitForEvent('download');await f.exportButton.click();await download;assert.deepEqual(f.calls.exports,['marketing','marketing']);
});
test('export locks its selection until the selected ZIP is returned',async t=>{
  const f=await open(t);let release;f.calls.hold=new Promise(r=>release=r);await f.picker.selectOption('docs');
  await f.exportButton.click();await f.page.waitForFunction(()=>document.querySelector('[aria-label="Office to export"]').disabled);
  assert.equal(await f.exportButton.isDisabled(),true);assert.equal(await f.page.evaluate(()=>panel.canDismiss()),false);
  const download=f.page.waitForEvent('download');release();await download;assert.deepEqual(f.calls.exports,['docs']);
});
test('validation only checks the uploaded ZIP and never imports or exports',async t=>{
  const f=await open(t);await f.file.setInputFiles({name:'one.zip',mimeType:'application/zip',buffer:Buffer.from('one')});
  await f.importing.getByRole('button',{name:'Verify office ZIP',exact:true}).click();await f.importing.getByText(/Valid package/).waitFor();
  assert.equal(f.calls.validate,1);assert.equal(f.calls.imports,0);assert.deepEqual(f.calls.exports,[]);
});
test('floor edits and failed Apply cannot discard or block the separate import draft',async t=>{
  const f=await open(t);await f.file.setInputFiles({name:'keep.zip',mimeType:'application/zip',buffer:Buffer.from('draft')});
  await f.page.getByLabel('Floor name',{exact:true}).fill('Renamed');f.calls.writeError='Save failed';
  await f.page.getByRole('button',{name:'Apply',exact:true}).click();await f.page.getByText('Save failed',{exact:true}).waitFor();
  await f.importing.getByRole('button',{name:'Preview office import',exact:true}).click();await f.page.getByLabel('Imported office name',{exact:true}).waitFor();
  assert.equal(await f.file.evaluate(el=>el.files[0].name),'keep.zip');assert.equal(f.calls.imports,0);
  await f.picker.selectOption('marketing');const download=f.page.waitForEvent('download');await f.exportButton.click();await download;assert.deepEqual(f.calls.exports,['marketing']);
});
test('completion refreshes export choices without discarding a second import draft or selection',async t=>{
  const f=await open(t);await f.picker.selectOption('marketing');
  const preview=f.importing.getByRole('button',{name:'Preview office import',exact:true});
  await f.file.setInputFiles({name:'one.zip',mimeType:'application/zip',buffer:Buffer.from('first')});await preview.click();await f.page.getByLabel('Imported office name',{exact:true}).waitFor();
  await f.importing.getByRole('button',{name:'Import office in pause',exact:true}).click();await f.importing.getByRole('button',{name:'Cancel import',exact:true}).waitFor();
  await f.file.setInputFiles({name:'two.zip',mimeType:'application/zip',buffer:Buffer.from('second')});await preview.click();await f.page.getByLabel('Imported office name',{exact:true}).fill('Keep latest draft');
  f.state.floors.push({...definition('import-new'),name:'New import'});f.calls.phase='completed';
  await f.picker.locator('option[value="import-new"]').waitFor({state:'attached'});
  assert.equal(await f.picker.inputValue(),'marketing');assert.equal(await f.page.getByLabel('Imported office name',{exact:true}).inputValue(),'Keep latest draft');
  assert.equal(await f.file.evaluate(el=>el.files[0].name),'two.zip');
  f.page.once('dialog',dialog=>dialog.dismiss());assert.equal(await f.page.evaluate(()=>panel.canDismiss()),false);
});
test('failed office list is retryable without replacing import file or its preview',async t=>{
  const f=await open(t);await f.picker.selectOption('docs');await f.file.setInputFiles({name:'draft.zip',mimeType:'application/zip',buffer:Buffer.from('draft')});
  await f.importing.getByRole('button',{name:'Preview office import',exact:true}).click();await f.page.getByLabel('Imported office name',{exact:true}).fill('Keep draft');
  f.calls.readError='Office list unavailable';await f.page.evaluate(()=>panel.load());await f.exporting.getByText('Office list unavailable',{exact:true}).waitFor();assert.equal(await f.exportButton.isDisabled(),true);
  f.calls.readError='';await f.page.evaluate(()=>panel.load());await f.page.waitForFunction(()=>!document.querySelector('[aria-label="Office to export"]').disabled);
  assert.equal(await f.picker.inputValue(),'docs');assert.equal(await f.page.getByLabel('Imported office name',{exact:true}).inputValue(),'Keep draft');assert.equal(await f.file.evaluate(el=>el.files[0].name),'draft.zip');
});


test('a rejected ZIP can be verified again without provisioning an office',async t=>{
  const f=await open(t);await f.file.setInputFiles({name:'one.zip',mimeType:'application/zip',buffer:Buffer.from('one')});
  f.calls.validationError='Fingerprint SHA-256 mismatch';
  const verify=f.importing.getByRole('button',{name:'Verify office ZIP',exact:true});await verify.click();
  await f.importing.getByText('Fingerprint SHA-256 mismatch',{exact:true}).waitFor();
  f.calls.validationError='';await verify.click();await f.importing.getByText(/Valid package/).waitFor();
  assert.equal(f.calls.validate,2);assert.equal(f.calls.imports,0);assert.deepEqual(f.calls.exports,[]);
});

test('import requires refreshed preview and explicit confirmation, then exposes cleanup retry',async t=>{
  const f=await open(t);await f.file.setInputFiles({name:'one.zip',mimeType:'application/zip',buffer:Buffer.from('one')});
  const preview=f.importing.getByRole('button',{name:'Preview office import',exact:true});
  const apply=f.importing.getByRole('button',{name:'Import office in pause',exact:true});
  await preview.click();await f.page.getByLabel('Imported office name',{exact:true}).fill('Renamed import');
  await f.page.getByLabel('Imported agent name · Pixel',{exact:true}).fill('Renamed Pixel');
  assert.equal(await apply.isDisabled(),true);assert.equal(f.calls.imports,0);
  await preview.click();await f.page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Import office in pause'&&!b.disabled));
  f.calls.phase='cleanup-required';await apply.click();
  const recover=f.importing.getByRole('button',{name:'Retry import cleanup',exact:true});await recover.waitFor();
  assert.equal(f.calls.imports,1);assert.equal(f.calls.importBody.options.officeName,'Renamed import');
  assert.equal(f.calls.importBody.options.agentNames['agent-1'],'Renamed Pixel');assert.deepEqual(f.calls.exports,[]);
  await recover.click();await f.page.waitForFunction(()=>![...document.querySelectorAll('button')].some(b=>b.textContent==='Retry import cleanup'));
  assert.equal(f.calls.recoveries,1);assert.equal(f.calls.imports,1);
});
