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

test('three agents can reuse the same provisional name without stale 3D labels', {timeout: 150000}, async () => {
  const page = await browser.newPage({viewport: {width: 960, height: 600}});
  try {
    await page.addInitScript(() => {
      localStorage.setItem('agent-office.profile', JSON.stringify({name:'Test',color:'#112233',look:{skin:0,hair:0,style:0,model:'male',hairstyle:'short'}}));
      localStorage.setItem('agent-office.graphics', JSON.stringify({quality:'economy',fps:30}));
    });
    const login = await page.request.post(base+'/api/login', {data: {password:'graphics-local-fixture'}, headers: {origin:base}});
    assert.equal(login.status(), 200);
    await page.goto(base+'/?floor='+encodeURIComponent(floor)+'&name=Test&x=0&y=0&z=6', {waitUntil:'domcontentloaded'});
    await page.waitForFunction(id => window.__office?.store.floor === id && window.__office.office.desks.size === 38, floor, {timeout:100000});
    const names = ['Classificatore Mail', 'Analista Mail', 'Segretario Mail'];
    const labels = await page.evaluate(names => {
      const {store, workerViews} = window.__office;
      const written = new WeakMap();
      const proto = CanvasRenderingContext2D.prototype, draw = proto.fillText;
      proto.fillText = function (text, ...args) {
        written.set(this.canvas, text);
        return draw.call(this, text, ...args);
      };
      try {
        const tags = names.map((name, i) => {
          const worker = {id:'test-'+i, deskId:'desk-'+(i+1), kind:'agent', provider:'codex',
            color:'#112233', status:'idle', acked:true, name:'Byte'};
          store.apply({t:'worker.update', worker});
          const model = workerViews.get(worker.id).model;
          store.apply({t:'worker.update', worker:{...worker, name}});
          return model.nameTag;
        });
        store.emit('workers');
        return tags.map(tag => tag.parent && written.get(tag.material.map.image));
      } finally {
        proto.fillText = draw;
      }
    }, names);
    assert.deepEqual(labels, names);
  } finally { await page.close(); }
});

test('built application visits the Industrial office, atrium and server room and shared meeting room with existing live bindings', {timeout:540000},async()=>{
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
    await page.waitForFunction(id=>window.__office?.store.floor===id&&window.__office.office.desks.size===38,floor,{timeout:100000});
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
    const snapshot=()=>page.evaluate(()=>{
      const {office,player,world,store,scene}=window.__office;
      let meshes=0;
      office.group.traverseVisible(o=>{if(o.isMesh)meshes++;});
      return {id:store.floor,visible:office.group.visible,attached:office.group.parent===scene,
        collision:player.colliders===office.colliders&&world().colliders===player.colliders,
        count:office.colliders.length,desks:office.desks.size,elevator:!!office.elevator,
        boards:Object.values(office.boardMeshes).every(m=>m.material.map?.isCanvasTexture),
        meshes,y:player.pos.y,street:player.street};
    });
    await page.waitForFunction(()=>window.__office.player.enabled,undefined,{timeout:60000});
    const initial=await snapshot();
    assert.ok(initial.meshes>20&&initial.collision&&initial.attached);
    // Simulate an interrupted landing after the client has sent floor.go.
    await page.evaluate(f=>{
      const o=window.__office,send=o.net.send.bind(o.net);
      o.net.send=m=>{
        if(m.t==='floor.go'&&m.floor===f){
          o.player.pos.y=-0.6;o.player.vy=-4;
          setTimeout(()=>send(m),250);return;
        }
        send(m);
      };
    },floor);
    for(const id of ['@lobby',floor,'@server-room',floor,'@roof',floor,'@lobby',floor]){
      await page.evaluate(id=>window.__office.ride(id),id);
      await page.waitForFunction(id=>window.__office.store.floor===id,id,{timeout:100000});
      await page.waitForFunction(()=>window.__office.player.enabled,undefined,{timeout:60000});
      if(id===floor){
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
        const current=await snapshot();
        assert.ok(current.visible&&current.attached&&current.collision&&current.boards&&current.elevator,JSON.stringify(current));
        assert.equal(current.count,initial.count);assert.equal(current.desks,initial.desks);
        assert.ok(Math.abs(current.y)<0.1&&current.street<0&&current.meshes>=initial.meshes*0.9,JSON.stringify(current));
        await page.evaluate(()=>{const p=window.__office.player;p.view=p.view==='third'?'first':'third';});
      }else assert.equal((await snapshot()).visible,false);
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
