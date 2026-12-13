import assert from 'node:assert/strict';
import {before,after,test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {createHash} from 'node:crypto';
let vite,browser,cache;
before(async()=>{cache=await mkdtemp(path.join(tmpdir(),'office-request-ui-'));vite=await createServer({configFile:false,cacheDir:cache,logLevel:'error',optimizeDeps:{noDiscovery:true},server:{host:'127.0.0.1',port:0,hmr:false}});await vite.listen();browser=await chromium.launch({channel:'chrome',headless:true});});
after(async()=>{await browser?.close();await vite?.close();if(cache)await rm(cache,{recursive:true,force:true});});
test('browser requester keeps retries idempotent and separates receipt, intake and actual delivery',async t=>{
  const page=await browser.newPage();t.after(()=>page.close());const commands=[];let fail=true,delivered=false;
  const bytes=Buffer.from('# Unicode 🧪\n'.repeat(3000)),digest=createHash('sha256').update(bytes).digest('hex');
  await page.route('**/api/requests/command',route=>{const body=route.request().postDataJSON();commands.push(body);const op=body.operation;
    if(op==='offices')return route.fulfill({json:{offices:[{id:'docs',name:'Synthetic documentation'}],next:null}});
    if(op==='policy')return route.fulfill({json:{policy:{hash:'policy-hash',guidance:'Approved rules <script>untrusted text</script>'}}});
    if(op==='submit'){if(fail){fail=false;return route.fulfill({status:503,json:{error:'SERVICE_UNAVAILABLE'}});}return route.fulfill({json:{request:'00000000-0000-4000-8000-000000000001',receipt:'received'}});}
    if(op==='status')return route.fulfill({json:{sequence:4,revision:2,progress:{phase:'analysis',at:1700000000000,sha:'a'.repeat(40),reviews:[{stage:'analysis',actors:['one'],required:2}]},sourceChecks:{results:[{index:0,required:false,status:'missing'}]},intake:'awaiting',tracker:{number:1,state:'open'},completion:{state:'pending',explanation:'Delivery not yet attested'}}});
    if(op==='delivery'){if(body.arguments.file){const offset=body.arguments.offset,end=Math.min(offset+24576,bytes.length);return route.fulfill({json:{file:{path:'pages/result.md',sha256:digest,bytes:bytes.length,offset,base64:bytes.subarray(offset,end).toString('base64'),next:end<bytes.length?end:null}}});}
      return route.fulfill({json:{delivery:delivered?{sha:'a'.repeat(40),evidence:{'Page and index are coherent':'Verified'},changes:{files:[{path:'pages/result.md',operation:'create',after:digest,bytes:bytes.length}]}}:null}});}
    if(op==='clarify')return route.fulfill({json:{receipt:'clarification-recorded'}});
    throw Error('Unexpected '+op);
  });
  await page.route('**/requests-panel',route=>route.fulfill({contentType:'text/html',body:'<script type="module">import {officeRequestsPanel} from "/src/client/ui/office-requests.ts";const p=officeRequestsPanel();document.body.append(p.element);p.load();</script>'}));
  await page.goto(vite.resolvedUrls.local[0]+'requests-panel');await page.getByText('Regole dell’ufficio caricate.',{exact:true}).waitFor();
  assert.equal(await page.locator('pre script').count(),0);
  await page.getByLabel('Fonti Markdown').fill('?pages/extra.md');
  await page.getByLabel('Titolo incarico',{exact:true}).fill('Update synthetic page and index');await page.getByLabel('Criteri di successo, uno per riga').fill('Page and index are coherent\nPublication verified');
  await page.getByRole('button',{name:'Invia incarico',exact:true}).click();await page.getByText('Operazione non completata: SERVICE_UNAVAILABLE').waitFor();
  await page.getByRole('button',{name:'Invia incarico',exact:true}).click();await page.getByText('Incarico ricevuto. Conserva l’identificativo della ricevuta.').waitFor();
  const submissions=commands.filter(c=>c.operation==='submit');assert.equal(submissions.length,2);assert.equal(submissions[0].arguments.key,submissions[1].arguments.key);
  await page.getByRole('button',{name:'Aggiorna stato',exact:true}).click();await page.getByText('Stato incarico: pending').waitFor();await page.getByText('Presa in carico: in attesa').waitFor();
  assert.deepEqual(submissions[1].arguments.sources,[{file:'pages/extra.md',required:false}]);
  await page.getByText('Analisi · 1/2 attestazioni').waitFor();
  await page.getByText('Fonte 1 facoltativa · missing').waitFor();
  await page.getByLabel('Chiarimento',{exact:true}).fill('Keep the original title');await page.getByRole('button',{name:'Invia chiarimento',exact:true}).click();await page.getByText('Chiarimento registrato; il Capo deve adottare la revisione.').waitFor();
  assert.equal(commands.find(c=>c.operation==='clarify').arguments.sequence,4);
  delivered=true;await page.getByRole('button',{name:'Aggiorna stato',exact:true}).click();await page.getByRole('button',{name:'Scarica pages/result.md',exact:true}).waitFor();
  const downloading=page.waitForEvent('download');await page.getByRole('button',{name:'Scarica pages/result.md',exact:true}).click();assert.equal((await downloading).suggestedFilename(),'result.md');
  await page.getByText('File scaricato e SHA-256 verificato.',{exact:true}).waitFor();assert.ok(commands.filter(c=>c.operation==='delivery'&&c.arguments.file).length>1);
});
