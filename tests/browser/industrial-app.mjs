import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

let application, browser, home, base, floor;
before(async () => {
  home=await mkdtemp(path.resolve('..','graphics-app-'));
  process.env.AGENT_OFFICE_CONNECTIONS_DIR=path.join(home,'connections');
  delete process.env.AGENT_OFFICE_CODEX_RUNTIME; // No Docker runtime or plugin service in this graphical fixture.
  const project=path.join(home,'office');await mkdir(project);
  execFileSync('git',['init','-q','--initial-branch=main',project]);
  await writeFile(path.join(project,'README.md'),'# Ufficio grafica locale\nDocumento di collaudo sintetico.\n');
  const {loadConfig}=await import('../../dist/server/server/config.js');
  const {startServer}=await import('../../dist/server/server/server.js');
  const config=loadConfig(['--home',home,'--password','graphics-local-fixture','--no-open']);
  config.project=project;config.port=0;config.host='127.0.0.1';
  application=await startServer(config,{publicDir:path.resolve(fileURLToPath(new URL('../../dist/public/',import.meta.url)))});
  base='http://127.0.0.1:'+application.server.address().port;
  floor=application.floors()[0]?.def.id;
  assert.ok(floor,'synthetic office is available');
  browser=await chromium.launch({channel:'chrome'});
});
after(async()=>{await browser?.close();application?.shutdown();if(home)await rm(home,{recursive:true,force:true});});

test('built application visits the Industrial office, atrium and server room and shared meeting room with existing live bindings', {timeout:180000},async()=>{
  const page=await browser.newPage({viewport:{width:960,height:600}});
  await page.addInitScript(()=>{
    localStorage.setItem('agent-office.profile',JSON.stringify({name:'CollaudoGrafica',color:'#112233',look:{skin:0,hair:0,style:0,model:'male',hairstyle:'short'}}));
    localStorage.setItem('agent-office.graphics',JSON.stringify({quality:'economy',fps:30}));
  });
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error')console.error('Client:',m.text());});
  page.on('requestfailed',r=>console.error('Request failed:',r.url(),r.failure()?.errorText));
  try{
    const login=await page.request.post(base+'/api/login',{data:{password:'graphics-local-fixture'},headers:{origin:base}});
    assert.equal(login.status(),200);
    console.log('Opening compiled application');
    await page.goto(base+'/?floor='+encodeURIComponent(floor)+'&name=CollaudoGrafica&x=0&y=0&z=6',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>!!window.__office,undefined,{timeout:30000});
    console.log('Application debug state ready');
    await page.waitForFunction(id=>window.__office?.store.floor===id&&window.__office.office.desks.size===38,floor,{timeout:60000});
    const office=await page.evaluate(()=>{
      const {office,store}=window.__office;
      return {boards:Object.values(office.boardMeshes).map(m=>!!m.material.map?.isCanvasTexture),
        meeting:!!office.meetingBoard.material.map?.isCanvasTexture,sign:!!office.meetingSign.material.map?.isCanvasTexture,
        whiteboard:!!office.whiteboard.material.map?.isCanvasTexture,workers:store.workers.size,
        chiefY:office.desks.get('chief-desk').def.y};
    });
    assert.ok(office.boards.every(Boolean)&&office.meeting&&office.sign&&office.whiteboard);
    assert.equal(office.workers,0);assert.equal(office.chiefY,0);
    console.log('Office live bindings verified');
    for(const id of ['@lobby','@server-room','@roof',floor]){
      await page.evaluate(id=>window.__office.ride(id),id);
      await page.waitForFunction(id=>window.__office.store.floor===id,id,{timeout:60000});
      await page.waitForFunction(()=>window.__office.player.enabled,undefined,{timeout:20000});
      console.log('Visited',id);
    }
    const state=await page.evaluate(()=>({floor:window.__office.store.floor,workers:window.__office.store.workers.size,
      seats:window.__office.atrium().interactables.filter(i=>i.kind==='seat').length,
      panels:window.__office.serverRoom().panels.interactables.length}));
    assert.deepEqual(state,{floor,workers:0,seats:10,panels:3});assert.deepEqual(errors,[]);
  }catch(error){
    console.error('Graphical fixture state:',await page.evaluate(()=>({url:location.href,scripts:[...document.scripts].map(s=>s.src),floor:window.__office?.store.floor,desks:window.__office?.office.desks.size,body:document.body.innerText.slice(0,600)})).catch(()=>({})),errors);
    throw error;
  }finally{await page.close();}
});
