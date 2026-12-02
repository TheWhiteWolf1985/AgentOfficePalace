import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';

let vite, browser, cache;
before(async () => {
  cache = await mkdtemp(path.join(os.tmpdir(), 'aop-industrial-'));
  vite = await createServer({ configFile: false, cacheDir: cache, logLevel:'error', server:{host:'127.0.0.1',port:0,hmr:false} });
  await vite.listen();
  browser = await chromium.launch({ channel:'chrome' });
});

test('Industrial server room keeps eight surfaces and three live panels, animates the door collision and retains rack PBR', {timeout:60000}, async () => {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  try {
    await page.route('**/industrial-server',r=>r.fulfill({contentType:'text/html',body:'<body style="margin:0"></body>'}));
    await page.goto(vite.resolvedUrls.local[0]+'industrial-server');
    const result=await page.evaluate(async()=>{
      const {preloadModels,COMMON_MODELS}=await import('/src/client/world/models.ts');
      const {buildServerRoom}=await import('/src/client/features/server-room/world.ts');
      const {createNightParts}=await import('/src/client/world/night.ts');
      const {SERVER_ROOM_DATA:data}=await import('/src/shared/server-room.ts');
      const {blockerAt}=await import('/src/client/player/collide.ts');
      const THREE=await import('/node_modules/three/build/three.module.js');
      await preloadModels([...COMMON_MODELS,'server_room']);
      const room=buildServerRoom(createNightParts());room.exterior.setFloors(0);room.elevator.setOpen(true);
      for(const name of Object.keys(data.surfaces))if(!room.group.getObjectByName(name)?.isMesh)throw Error('Missing server surface '+name);
      if(room.panels.interactables.length!==3)throw Error('Server panel count changed');
      for(const panel of data.panels)if(!room.group.getObjectByName(panel.surface_node).material.map?.isCanvasTexture)throw Error('Lost live panel '+panel.surface_node);
      room.panels.update(undefined,'',false);
      const body={pos:new THREE.Vector3(8,0,0),grounded:true,stepOffset:0,colliders:room.colliders};
      if(!blockerAt(body,6.1,0,0))throw Error('Closed door is not solid');
      const rotor=room.group.getObjectByName('server_v12_extractor_01_01_rotor'),rotation=rotor.rotation.y;
      room.update(1,[{x:7,y:0,z:0}]);
      if(blockerAt(body,6.1,0,0))throw Error('Open door blocks its passage');
      if(rotor.rotation.y===rotation)throw Error('Extractor rotor is static');
      const materials=new Set();room.group.traverse(n=>{if(n.isMesh)for(const m of Array.isArray(n.material)?n.material:[n.material])materials.add(m);});
      const pbr=[...materials].filter(m=>m.isMeshStandardMaterial&&m.normalMap).length;
      if(!pbr||![...materials].some(m=>m.name==='server_v12_rack_mat_glass'&&m.transparent&&!m.depthWrite))throw Error('Rack PBR or glass missing');
      const floor=[...materials].find(m=>m.name==='server_v12_mat_tile_light_gray');
      if(!floor||floor.map||floor.normalMap)throw Error('Server floor lost its uniform finish');
      const scene=new THREE.Scene();scene.background=new THREE.Color('#d1d6dc');scene.add(room.group,new THREE.HemisphereLight('#fff5e6','#c9a27a',1.5));
      const camera=new THREE.PerspectiveCamera(65,1440/900,.1,100);camera.position.set(15,1.8,9);camera.lookAt(-5,1.6,-5);
      const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setSize(1440,900);renderer.outputColorSpace=THREE.SRGBColorSpace;
      document.body.append(renderer.domElement);renderer.render(scene,camera);
      return {pbr,surfaces:Object.keys(data.surfaces).length,panels:room.panels.interactables.length,draws:renderer.info.render.calls};
    });
    assert.equal(result.surfaces,8);assert.equal(result.panels,3);assert.ok(result.pbr&&result.draws);assert.deepEqual(errors,[]);
    if(process.env.AOP_GRAPHICS_EVIDENCE_DIR){await mkdir(process.env.AOP_GRAPHICS_EVIDENCE_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.AOP_GRAPHICS_EVIDENCE_DIR,'server.png')});}
  }finally{await page.close();}
});
after(async () => { await browser?.close(); await vite?.close(); if(cache) await rm(cache,{recursive:true,force:true}); });

test('Industrial shared meeting room preserves nineteen seats, whiteboard, PBR and the moving door collider', {timeout:60000}, async()=>{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.route('**/industrial-conference',r=>r.fulfill({contentType:'text/html',body:'<body style="margin:0"></body>'}));
    await page.goto(vite.resolvedUrls.local[0]+'industrial-conference');
    const result=await page.evaluate(async()=>{
      const {preloadModels,COMMON_MODELS}=await import('/src/client/world/models.ts');
      const {buildRooftop}=await import('/src/client/features/rooftop/world.ts');
      const {createNightParts}=await import('/src/client/world/night.ts');
      const {blockerAt}=await import('/src/client/player/collide.ts');
      const THREE=await import('/node_modules/three/build/three.module.js');
      await preloadModels([...COMMON_MODELS,'conference_room']);
      const room=buildRooftop(createNightParts());room.setFloors(0);room.elevator.setOpen(true);
      if(!room.group.getObjectByName('whiteboard_surface')?.material.map?.isCanvasTexture)throw Error('Shared whiteboard lost its canvas');
      const body={pos:new THREE.Vector3(5,0,0),grounded:true,stepOffset:0,colliders:room.colliders};
      if(!blockerAt(body,3.6,0,0))throw Error('Closed conference door is not solid');
      room.update(1,[{x:4,y:0,z:0}]);
      if(blockerAt(body,3.6,0,0))throw Error('Open conference door blocks passage');
      const materials=new Set();room.group.traverse(n=>{if(n.isMesh)for(const m of Array.isArray(n.material)?n.material:[n.material])materials.add(m);});
      const pbr=[...materials].filter(m=>m.isMeshStandardMaterial&&m.normalMap).length;
      if(!pbr||![...materials].some(m=>m.name==='riunioni_ind_vetro_trasparente'&&m.transparent&&!m.depthWrite))throw Error('Conference PBR or glass missing');
      if(room.colliders.filter(c=>!room.elevator.colliders.includes(c)).some(c=>c.minX<9.5&&c.maxX>7.5&&c.minZ<-10.8&&c.maxZ>-12.8&&c.top>0))throw Error('Conference shaft blocked');
      const scene=new THREE.Scene();scene.background=new THREE.Color('#d1d6dc');scene.add(room.group,new THREE.HemisphereLight('#fff5e6','#c9a27a',1.5));
      const camera=new THREE.PerspectiveCamera(65,1440/900,.1,100);camera.position.set(-15,1.8,9);camera.lookAt(-4,1.8,-8);
      const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setSize(1440,900);renderer.outputColorSpace=THREE.SRGBColorSpace;
      document.body.append(renderer.domElement);renderer.render(scene,camera);
      return {pbr,seats:room.interactables.filter(i=>i.kind==='seat').length,draws:renderer.info.render.calls};
    });
    assert.equal(result.seats,19);assert.ok(result.pbr&&result.draws);assert.deepEqual(errors,[]);
    if(process.env.AOP_GRAPHICS_EVIDENCE_DIR){await mkdir(process.env.AOP_GRAPHICS_EVIDENCE_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.AOP_GRAPHICS_EVIDENCE_DIR,'conference.png')});}
  }finally{await page.close();}
});

test('Industrial office renders the current rooms at ground level with its delivered finishes', {timeout:60000},async()=>{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  try{
    await page.route('**/industrial-office-preview',r=>r.fulfill({contentType:'text/html',body:'<body style="margin:0"></body>'}));
    await page.goto(vite.resolvedUrls.local[0]+'industrial-office-preview');
    await page.evaluate(async()=>{
      const {preloadModels,OFFICE_MODELS}=await import('/src/client/world/models.ts');
      const {buildOffice}=await import('/src/client/world/office/build.ts');
      const THREE=await import('/node_modules/three/build/three.module.js');
      await preloadModels(OFFICE_MODELS);const office=buildOffice();office.setLevel(0,1);
      office.update(1,1,[{x:8.1,y:0,z:12.1},{x:-16.3,y:0,z:7.2}]);
      const scene=new THREE.Scene();scene.background=new THREE.Color('#d1d6dc');scene.add(office.group,new THREE.HemisphereLight('#fff5e6','#c9a27a',1.5));
      const camera=new THREE.PerspectiveCamera(65,1440/900,.1,100);camera.position.set(4.5,1.8,-7);camera.lookAt(0,1.7,11);
      const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setSize(1440,900);renderer.outputColorSpace=THREE.SRGBColorSpace;
      document.body.append(renderer.domElement);renderer.render(scene,camera);
      if(!renderer.info.render.calls)throw Error('Office render is empty');
    });
    if(process.env.AOP_GRAPHICS_EVIDENCE_DIR){await mkdir(process.env.AOP_GRAPHICS_EVIDENCE_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.AOP_GRAPHICS_EVIDENCE_DIR,'office.png')});}
  }finally{await page.close();}
});

test('Industrial atrium preserves reception, ten seats, logo binding, transparent PBR and the empty shaft', {timeout:60000}, async () => {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[]; page.on('pageerror', e => errors.push(e.message));
  try {
    await page.route('**/industrial-atrium', r=>r.fulfill({contentType:'text/html',body:'<body style="margin:0"></body>'}));
    await page.goto(vite.resolvedUrls.local[0]+'industrial-atrium');
    const result = await page.evaluate(async () => {
      const {preloadModels,COMMON_MODELS} = await import('/src/client/world/models.ts');
      const {buildAtrium} = await import('/src/client/features/atrium/world.ts');
      const {createNightParts} = await import('/src/client/world/night.ts');
      const {ATRIUM_DATA} = await import('/src/shared/atrium.ts');
      const THREE = await import('/node_modules/three/build/three.module.js');
      await preloadModels(COMMON_MODELS);
      const room=buildAtrium(createNightParts());room.exterior.setFloors(0); room.elevator.setOpen(true); room.elevator.update(1);
      const logo=room.group.getObjectByName(ATRIUM_DATA.logo.surface);
      if(!logo?.material.map?.isCanvasTexture) throw Error('Reception logo lost its live canvas');
      if(room.group.getObjectByName('reception-staff')?.children.length!==2) throw Error('Reception staff missing');
      const materials=new Set(); room.group.traverse(n=>{if(n.isMesh)for(const m of Array.isArray(n.material)?n.material:[n.material])materials.add(m);});
      const pbr=[...materials].filter(m=>m.isMeshStandardMaterial&&m.map&&m.normalMap).length;
      const glass=[...materials].some(m=>m.isMeshStandardMaterial&&m.transparent&&Math.abs(m.opacity-.12)<1e-6&&!m.depthWrite);
      if(pbr<3||!glass)throw Error('Atrium PBR or glass missing');
      const fixed=room.colliders.filter(c=>!room.elevator.colliders.includes(c));
      if(fixed.some(c=>c.minX<9.5&&c.maxX>7.5&&c.minZ<-10.8&&c.maxZ>-12.8&&c.top>0))throw Error('Fixed atrium collider fills shaft');
      const scene=new THREE.Scene(); scene.background=new THREE.Color('#d1d6dc');scene.add(room.group,new THREE.HemisphereLight('#fff5e6','#c9a27a',1.5));
      const camera=new THREE.PerspectiveCamera(65,1440/900,.1,100);camera.position.set(0,1.8,9);camera.lookAt(0,1.8,-9);
      const renderer=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});renderer.setSize(1440,900);renderer.outputColorSpace=THREE.SRGBColorSpace;
      document.body.append(renderer.domElement);renderer.render(scene,camera);
      window.graphicsPreview={room,scene,camera,renderer};
      return {pbr,glass,seats:room.interactables.filter(i=>i.kind==='seat').length,draws:renderer.info.render.calls};
    });
    assert.equal(result.seats,10); assert.ok(result.pbr>=3&&result.glass); assert.ok(result.draws>0); assert.deepEqual(errors,[]);
    if(process.env.AOP_GRAPHICS_EVIDENCE_DIR){await mkdir(process.env.AOP_GRAPHICS_EVIDENCE_DIR,{recursive:true});await page.screenshot({path:path.join(process.env.AOP_GRAPHICS_EVIDENCE_DIR,'atrium.png')});}
  } finally {await page.close();}
});
