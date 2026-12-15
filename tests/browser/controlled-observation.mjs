import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';

let vite,browser,cache;
before(async()=>{cache=await mkdtemp(path.join(tmpdir(),'office-request-ui-'));vite=await createServer({configFile:false,cacheDir:cache,logLevel:'error',optimizeDeps:{include:["@xterm/xterm","@xterm/addon-fit","@xterm/addon-search"]},server:{host:'127.0.0.1',port:0,hmr:false}});await vite.listen();browser=await chromium.launch({channel:'chrome',headless:true});});
after(async()=>{await browser?.close();await vite?.close();if(cache)await rm(cache,{recursive:true,force:true});});

test('controlled queue and read-only terminal show real updates without sending input',async t=>{
  const page=await browser.newPage();t.after(()=>page.close());page.setDefaultTimeout(25000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/observation',r=>r.fulfill({contentType:'text/html',body:'<body><div id="modal-root"></div><div id="toasts"></div></body>'}));
  await page.goto(vite.resolvedUrls.local[0]+'observation');
  await page.evaluate(async()=>{
    const {store}=await import('/src/client/state/index.ts');
    const {openQueue}=await import('/src/client/ui/queue.ts');
    const {openTerminal,routeTerminalMessage}=await import('/src/client/ui/terminal.ts');
    window.sent=[];
    const net={send:m=>sent.push(m.t)};
    store.workers.set('a',{id:'a',kind:'agent',provider:'codex',name:'Ada',status:'working',color:'#abc',cols:80,rows:24,viewerIds:[]});
    store.queue={maxWorkers:0,tasks:[],controlled:[{number:31,title:'Verifica',revision:2,attempt:1,phase:'analysis',assigned:[{id:'a'}],
      reviews:[{stage:'analysis',actors:['a'],required:2}],at:Date.now(),waitingFor:1}]};
    window.observe=()=>{openTerminal(net,'a');routeTerminalMessage({t:'term.snapshot',workerId:'a',cols:80,rows:24,data:'storico',readOnly:true});
      routeTerminalMessage({t:'term.data',workerId:'a',data:' corrente'});};
    openQueue(net,{});
  });
  assert.match(await page.locator('body').innerText(),/#31 · Verifica · Analisi/);
  assert.match(await page.locator('body').innerText(),/1\/2 attestazioni · Ada/);
  assert.equal(await page.locator('form:visible').count(),0);
  await page.keyboard.press('Escape');
  await page.evaluate(async()=>{
    const {store}=await import('/src/client/state/index.ts');
    const {openQueue}=await import('/src/client/ui/queue.ts');
    Object.assign(store.queue.controlled[0],{phase:'blocked',waitingFor:'DOCUMENT_REGISTRY_METADATA',
      recovery:'Verificare il frontmatter e ripetere stage-changes.'});
    openQueue({send:m=>sent.push(m.t)},{});
  });
  assert.match(await page.locator('body').innerText(),/DOCUMENT_REGISTRY_METADATA/);
  assert.match(await page.locator('body').innerText(),/ripetere stage-changes/);
  await page.keyboard.press('Escape');
  for(let i=0;i<2;i++){
    await page.evaluate(()=>window.observe());
    await page.getByText('Sola lettura',{exact:true}).waitFor();
    await page.waitForFunction(()=>document.querySelector('.xterm-rows')?.textContent.includes('storico corrente'));
    await page.keyboard.type('x');await page.keyboard.press('Enter');await page.keyboard.press('Escape');
    await page.locator('.term-host').waitFor({state:'detached'});
  }
  assert.deepEqual(await page.evaluate(()=>window.sent),['worker.attach','worker.detach','worker.attach','worker.detach']);
  assert.deepEqual(errors,[]);
});
