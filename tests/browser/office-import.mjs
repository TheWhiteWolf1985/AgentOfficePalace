import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

let vite,browser,cache;
before(async()=>{
  cache=await mkdtemp(path.join(os.tmpdir(),'office-import-ui-'));
  vite=await createServer({configFile:false,cacheDir:cache,logLevel:'error',optimizeDeps:{noDiscovery:true},server:{host:'127.0.0.1',port:0,hmr:false}});
  await vite.listen();browser=await chromium.launch({channel:'chrome',headless:true});
});
after(async()=>{await browser?.close();await vite?.close();if(cache)await rm(cache,{recursive:true,force:true});});
const preview=body=>({packageSha256:'a'.repeat(64),confirmation:'preview-'+body.id,officeName:body.options?.officeName??'Documenti',
  profile:{mode:'controlled',policy:{guidance:'Approved office rules'}},prompts:{'agent-1':'Synthetic role'},repository:body.options?.createPrivateRepository?'uffici/Uff_import':'',workspace:'/projects/import/workspace',warnings:[],agents:[{key:'agent-1',originalName:'Pixel',
    name:body.options?.agentNames?.['agent-1']??'Pixel',role:'operator',deskId:'desk-1',model:'gpt-6.1-terra',effort:'high',modelSource:'explicit',effortSource:'explicit'}]});
async function open(t,handler){
  const page=await browser.newPage();t.after(()=>page.close());
  await page.route('**/api/office-packages/**',handler);
  await page.route('**/import-panel',route=>route.fulfill({contentType:'text/html',body:`<body><input id="file" type="file"><script type="module">
    import {officeImportControls} from '/src/client/ui/office-import.ts';window.notifications=[];
    window.panel=officeImportControls(document.querySelector('#file'),()=>true,id=>notifications.push(id));document.body.append(panel.element);
    </script></body>`}));
  await page.goto(vite.resolvedUrls.local[0]+'import-panel',{waitUntil:'domcontentloaded'});
  await page.getByRole('button',{name:'Preview office import',exact:true}).waitFor();
  await page.locator('#file').setInputFiles({name:'one.zip',mimeType:'application/zip',buffer:Buffer.from('first package')});
  return page;
}
const check=page=>page.getByRole('button',{name:'Preview office import',exact:true});
const apply=page=>page.getByRole('button',{name:'Import office in pause',exact:true});
const awaitIdle=page=>page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Preview office import'&&!b.disabled));

test('a stale preview preserves newer names and requires confirmation of their refreshed values',async t=>{
  let release,arrived,count=0,accepted;
  const pending=new Promise(r=>arrived=r),response=new Promise(r=>release=r);
  const page=await open(t,async route=>{
    const body=route.request().postDataJSON(),action=route.request().url().split('/').pop();
    if(action==='operations')return route.fulfill({json:[]});
    if(action==='preview'){if(++count===2){arrived();await response;}return route.fulfill({json:preview(body)});}
    if(action==='import'){accepted=body;return route.fulfill({status:202,json:{id:body.id,state:'completed',stage:'completed',officeName:body.options.officeName,remaining:[],floorId:'new'}});}
    throw Error('Unexpected '+action);
  });
  await check(page).click();await page.getByLabel('Imported office name',{exact:true}).waitFor();
  assert.equal(await page.getByRole('checkbox').first().isChecked(),false);
  assert.match(await page.locator('body').textContent(),/Approved office rules/);
  assert.match(await page.locator('body').textContent(),/Synthetic role/);
  await page.getByLabel('Imported office name',{exact:true}).fill('First edit');await check(page).click();await pending;
  await page.getByLabel('Imported office name',{exact:true}).fill('Keep latest office');
  await page.getByLabel('Imported agent name · Pixel',{exact:true}).fill('Keep latest Pixel');
  release();await awaitIdle(page);
  assert.equal(await page.getByLabel('Imported office name',{exact:true}).inputValue(),'Keep latest office');
  assert.equal(await page.getByLabel('Imported agent name · Pixel',{exact:true}).inputValue(),'Keep latest Pixel');
  assert.equal(await apply(page).isDisabled(),true);
  await check(page).click();await awaitIdle(page);assert.equal(await apply(page).isEnabled(),true);
  await apply(page).click();assert.equal(accepted.options.officeName,'Keep latest office');assert.equal(accepted.options.agentNames['agent-1'],'Keep latest Pixel');
});

test('changing the ZIP invalidates an in-flight preview and re-encodes the replacement',async t=>{
  let release,arrived,count=0,last;
  const pending=new Promise(r=>arrived=r),response=new Promise(r=>release=r);
  const page=await open(t,async route=>{
    const body=route.request().postDataJSON(),action=route.request().url().split('/').pop();
    if(action==='operations')return route.fulfill({json:[]});
    if(action==='preview'){last=body;if(++count===1){arrived();await response;}return route.fulfill({json:preview(body)});}
    throw Error('Unexpected '+action);
  });
  await check(page).click();await pending;
  await page.locator('#file').setInputFiles({name:'replacement.zip',mimeType:'application/zip',buffer:Buffer.from('replacement package')});
  release();await awaitIdle(page);
  assert.equal(await page.getByLabel('Imported office name',{exact:true}).count(),0);assert.equal(await apply(page).isDisabled(),true);
  await check(page).click();await page.getByLabel('Imported office name',{exact:true}).waitFor();
  assert.equal(Buffer.from(last.packageBase64,'base64').toString(),'replacement package');assert.equal(await apply(page).isEnabled(),true);
});

for(const dispose of [false,true])test('poll retry after a transient network failure '+(dispose?'stops on dispose':'observes completion once'),async t=>{
  let operation,polls=0,failures=0;
  const page=await open(t,async route=>{
    const body=route.request().postDataJSON(),action=route.request().url().split('/').pop();
    if(action==='preview')return route.fulfill({json:preview(body)});
    if(action==='import'){operation={id:body.id,state:'running',stage:'cloning',officeName:'Documenti',remaining:[]};return route.fulfill({status:202,json:operation});}
    if(action==='operations'){
      polls++;if(operation&&polls===3){failures++;return route.abort('connectionreset');}
      return route.fulfill({json:operation?[{...operation,...(polls>=4?{state:'completed',floorId:'import-new'}:{})}]:[]});
    }
    throw Error('Unexpected '+action);
  });
  await check(page).click();await page.getByLabel('Imported office name',{exact:true}).waitFor();await apply(page).click();
  await page.waitForFunction(()=>document.body.textContent.includes('Failed to fetch'));
  assert.equal(failures,1);
  if(dispose){const before=polls;await page.evaluate(()=>panel.dispose());await page.waitForTimeout(2000);assert.equal(polls,before);assert.deepEqual(await page.evaluate(()=>notifications),[]);}
  else{await page.waitForFunction(()=>notifications.length===1,{},{timeout:10000});assert.ok(polls>=4);assert.deepEqual(await page.evaluate(()=>notifications),['import-new']);assert.equal(await page.getByRole('button',{name:'Cancel import',exact:true}).count(),0);}
});
