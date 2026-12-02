import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

let vite, browser, cache;
before(async () => {
  cache = await mkdtemp(path.join(os.tmpdir(), 'office-model-'));
  vite = await createServer({ configFile: false, cacheDir: cache, logLevel: 'error', server: { host: '127.0.0.1', port: 0, hmr: false } });
  await vite.listen();
  browser = await chromium.launch({ channel: 'chrome' });
});
after(async () => { await browser?.close(); await vite?.close(); if (cache) await rm(cache, { recursive: true, force: true }); });

test('all office levels use the closed Blender room, live surfaces and persistent seat anchors', { timeout: 60000 }, async () => {
  const page = await browser.newPage();
  page.on('pageerror', e => console.error('pageerror:', e.message));
  try {
    await page.route('**/office-model-test', r => r.fulfill({ contentType: 'text/html', body: '<body></body>' }));
    await page.goto(vite.resolvedUrls.local[0] + 'office-model-test');
    const result = await page.evaluate(async () => {
      const { OFFICE_MODELS, preloadModels } = await import('/src/client/world/models.ts');
      const { buildOffice } = await import('/src/client/world/office/build.ts');
      await preloadModels(OFFICE_MODELS);
      const office = buildOffice();
      const { CHIEF_DESK, WHITEBOARD } = await import('/src/shared/layout.ts');
      const { blockerAt, stepTo } = await import('/src/client/player/collide.ts');
      const { Laptop } = await import('/src/client/features/workers/laptop.ts');
      const { Worker } = await import('/src/client/world/character/worker.ts');
      const chief = office.desks.get(CHIEF_DESK.id);
      const interaction = office.interactables.filter(i => i.deskId === CHIEF_DESK.id);
      if (!chief?.monitor || interaction.length !== 1 || interaction[0].y !== 0 ||
          office.interactables.some(i => i.seatId === 'boss-chair')) throw Error('Chief desk registration');
      office.group.updateMatrixWorld(true);
      const { Vector3 } = await import('/node_modules/three/build/three.module.js');
      const chairPosition = chief.seatAnchor.getWorldPosition(new Vector3());
      if (Math.abs(chairPosition.x-14)>0.01 || Math.abs(chairPosition.z-11.2)>0.01 || Math.abs(chairPosition.y-.5)>0.01) throw Error('Chief is not at the ground-floor chair');
      const worker = new Worker('Capo ufficio','#112233'), laptop = new Laptop();
      chief.seatAnchor.add(worker.root); chief.laptopAnchor.add(laptop.root);
      laptop.setMonitor(chief.monitor);
      laptop.update(1,undefined,0);
      if (!chief.monitor.material.map?.isCanvasTexture || laptop.root.visible || chief.monitor.material.color.getHex()!==0xffffff) throw Error('Chief terminal monitor');
      if (Math.abs(worker.root.getWorldPosition(new Vector3()).y-.5)>.01) throw Error('Chief avatar elevation');
      laptop.setMonitor();
      if (chief.monitor.material.map || !laptop.root.visible) throw Error('Stale chief monitor after reassignment');
      const replacement = new Laptop();
      laptop.setMonitor(chief.monitor); replacement.setMonitor(chief.monitor);
      const newTexture = chief.monitor.material.map;
      laptop.setMonitor();
      if (chief.monitor.material.map !== newTexture) throw Error('Previous chief cleared the new chief monitor');
      replacement.dispose();
      worker.root.removeFromParent(); laptop.root.removeFromParent(); worker.dispose(); laptop.dispose();
      const drawn = [];
      const context = CanvasRenderingContext2D.prototype;
      const fillText = context.fillText;
      context.fillText = function (text, ...args) { drawn.push(text); return fillText.call(this, text, ...args); };
      try {
        for (const name of ['TEST', 'Ufficio contabilità']) {
          office.setProjectName(name);
          if (!drawn.includes(name) || office.elevator.group.getObjectsByProperty('name', 'elevator-floor-sign').length !== 1 ||
              office.elevator.group.getObjectByName('Mesh_450')) throw Error('Incorrect elevator sign for ' + name);
        }
      } finally { context.fillText = fillText; }
      const actual = [];
      const anchor = office.desks.get('desk-17').seatAnchor;
      for (const i of [0, 1, 2]) {
        office.setLevel(i, 3, [0, 1, 2]);
        for (const level of [0, 1, 2, 0]) {
          office.setWing(level);
          const desks = [...office.desks.values()].filter(d => d.group.visible && d.def.id.startsWith('desk-'));
          const available = office.interactables.filter(it => !it.off && it.kind === 'desk' && it.deskId.startsWith('desk-'));
          if (available.length !== desks.length || office.desks.get('desk-17').seatAnchor !== anchor) throw Error('Inconsistent desk anchors');
          actual.push(desks.length);
          // Check the loaded GLB, not a duplicate of its old exported interaction coordinates.
          office.group.updateMatrixWorld(true);
          const board = office.group.getObjectByName('superficie_lavagna_condivisa').getWorldPosition(new Vector3());
          if (Math.abs(board.x - WHITEBOARD.x) > 0.001 || Math.abs(board.z - (WHITEBOARD.z + 0.04)) > 0.001) throw Error('Whiteboard layout drifted from Blender');
          const it = office.interactables.filter(it => it.kind === 'whiteboard');
          if (it.length !== 1 || Math.abs(it[0].x - board.x) > 0.001 || Math.abs(it[0].z - (board.z + 1.66)) > 0.001) throw Error('Stale whiteboard interaction');
          const body = { pos: new Vector3(5.4, 0, -6.6), colliders: office.colliders, grounded: true, stepOffset: 0 };
          for (let n = 0; n <= 24; n++) stepTo(body, 5.4, -6.6 + n * 0.1);
          if (Math.abs(body.pos.z + 4.2) > 0.001 || blockerAt(body, 3.2, -5.4, 0) || blockerAt(body, 7.6, -5.4, 0)) throw Error('Phantom whiteboard collider');
          const solid = blockerAt(body, board.x, board.z, 0);
          if (!solid || Math.abs((solid.minX + solid.maxX) / 2 - board.x) > 0.001 || Math.abs((solid.minZ + solid.maxZ) / 2 - WHITEBOARD.z) > 0.001 || Math.abs(solid.maxX - solid.minX - 4.3) > 0.001) throw Error('Whiteboard collider does not match the model');
          body.pos.set(it[0].x, 0, it[0].z);
          if (blockerAt(body, body.pos.x, body.pos.z, 0)) throw Error('Whiteboard interaction is inaccessible');
          for (let n = 0; n < 25; n++) stepTo(body, body.pos.x, body.pos.z - 0.1);
          if (Math.abs(body.pos.z - (solid.maxZ + 0.32)) > 0.001) throw Error('Avatar walks through the relocated whiteboard');
        }
      }
      const base = office.group.getObjectByName('Collegamenti_ufficio_unico');
      const formerlyOpen = office.interactables.filter(i => ['pole', 'ladder', 'gong', 'expand'].includes(i.kind));
      const floor = office.colliders.filter(c => c.top === 0 && c.bottom < 0).length >= 3;
      const ceiling = office.colliders.filter(c => c.bottom === 6.8).length >= 3;
      const faceNames = ['issues', 'pulls', 'queue', 'services', 'tv', 'riunioni', 'targa_riunioni', 'lavagna_condivisa'];
      const faces = faceNames.map(name => {
        const face = office.group.getObjectByName('superficie_' + name);
        const { position, uv } = face.geometry.attributes;
        for (let i = 0; i < position.count; i++) {
          if (uv.getX(i) !== Number(position.getX(i) > 0) || uv.getY(i) !== Number(position.getY(i) > 0)) {
            throw Error('Canvas or video would be mirrored on ' + name);
          }
        }
        return face.isMesh;
      });
      const shelf = office.interactables.find(i => i.kind === 'bookshelf');
      const bagCount = office.colliders.length;
      const added = office.setBeanbags(new Set(['beanbag-7'])).length;
      office.setBeanbags(new Set());
      const leaf = office.group.getObjectByName('anta_saletta_dx');
      const closed = leaf.position.x;
      office.update(1, 1, [{ x: -16.3, z: 8.15, y: 0 }]);
      const opened = leaf.position.x;
      office.update(2, 1, []);
      office.elevator.setOpen(true);
      office.update(3, 1, []);
      return { actual, base: !!base, removed: formerlyOpen.length, floor: !!floor, ceiling: !!ceiling, faces, shelf: [shelf.x, shelf.z],
        lift: office.elevator.open && office.elevator.settled, meeting: opened > closed && leaf.position.x === closed,
        bags: added === 1 && bagCount === office.colliders.length };
    });
    assert.deepEqual(result.actual, [16,18,20,16,16,18,20,16,16,18,20,16]);
    assert.deepEqual(result.shelf, [-4, 11.59]);
    assert.equal(result.removed, 0);
    assert.ok(result.faces.every(Boolean));
    for (const key of ['base','floor','ceiling','lift','meeting','bags']) assert.equal(result[key], true, key);
  } finally { await page.close(); }
});

test('Industrial office preserves PBR, moves the meeting surface and opens both room doors with matching collision', { timeout: 60000 }, async () => {
  const page = await browser.newPage();
  try {
    await page.route('**/industrial-office-test', r => r.fulfill({ contentType: 'text/html', body: '<body style="margin:0"></body>' }));
    await page.goto(vite.resolvedUrls.local[0] + 'industrial-office-test');
    const result = await page.evaluate(async () => {
      const { OFFICE_MODELS, preloadModels } = await import('/src/client/world/models.ts');
      const { buildOffice } = await import('/src/client/world/office/build.ts');
      const { OFFICE_MODEL_DATA: data } = await import('/src/shared/office-model-data.ts');
      const THREE = await import('/node_modules/three/build/three.module.js');
      await preloadModels(OFFICE_MODELS);
      const office = buildOffice();
      office.setLevel(0,1);
      office.group.updateMatrixWorld(true);
      const board = office.meetingBoard.getWorldPosition(new THREE.Vector3());
      if (Math.abs(board.x-data.surfaces.riunioni.x)>.001 || Math.abs(board.z-data.surfaces.riunioni.z)>.001) throw Error('Meeting surface did not move with its room');
      const materials = new Set();
      office.group.traverse(n => { if(n.isMesh) for (const m of Array.isArray(n.material)?n.material:[n.material]) materials.add(m); });
      const mapped = [...materials].filter(m => m.isMeshStandardMaterial && m.map && m.normalMap);
      if (mapped.length<5 || ![...materials].some(m => m.transparent && Math.abs(m.opacity-.12)<1e-6 && m.depthWrite===false)) throw Error('PBR or glass was lost: '+JSON.stringify({mapped:mapped.length,glass:[...materials].filter(m=>m.transparent).map(m=>[m.name,m.opacity,m.depthWrite])}));
      const leaf = office.group.getObjectByName('anta_capo_terra');
      const closed = leaf.rotation.y;
      const before = new THREE.Box3().setFromObject(leaf);
      office.update(1,1,[{x:8.1,y:0,z:12.1}]);
      if (Math.abs(leaf.rotation.y-closed)<1) throw Error('Chief door did not open');
      const bounds = new THREE.Box3().setFromObject(leaf);
      const dynamic = office.colliders.find(c => Math.abs(c.minX-bounds.min.x)<.001 && Math.abs(c.maxZ-bounds.max.z)<.001 && Math.abs(c.top-bounds.max.y)<.001);
      if (!dynamic || Math.abs(before.maxZ-bounds.max.z)<.1) throw Error('Chief door collision did not follow its leaf');
      office.update(2,1,[]);
      if (leaf.rotation.y!==closed) throw Error('Chief door did not close');
      for (const count of [1,2,3]) for (let index=0;index<count;index++) {
        office.setLevel(index,count);
        const removed=[];
        office.group.traverse(node=>{
          if (/^(ladder|pole)(?:\.\d+)?$/i.test(node.name) || ['ladder','pole'].includes(node.userData.interazione?.kind)) removed.push(node.name);
        });
        if(removed.length || office.interactables.some(i=>['ladder','pole'].includes(i.kind))) throw Error('Removed accesses returned: '+removed.join(','));
        const closedFloor=office.group.getObjectByName('Collegamenti_ufficio_unico');
        const closedCeiling=office.group.getObjectByName('Soffitto_amovibile');
        if(!closedFloor?.visible || !closedCeiling?.visible) throw Error('Closed office shell hidden for '+index+'/'+count);
        office.group.updateMatrixWorld(true);
        for(const [x,z] of [[-17.2,0],[6.8,1.6]]) {
          const floorHit=new THREE.Raycaster(new THREE.Vector3(x,.5,z),new THREE.Vector3(0,-1,0),0,.6).intersectObject(closedFloor,true)[0];
          const ceilingHit=new THREE.Raycaster(new THREE.Vector3(x,6.5,z),new THREE.Vector3(0,1,0),0,.4).intersectObject(closedCeiling,true)[0];
          if(!floorHit || !ceilingHit) throw Error('Unclosed access opening at '+x+','+z+' on '+index+'/'+count);
        }
        for (const wing of [0,1,2]) {
          office.setWing(wing);
          if (office.colliders.some(c => c.top>0 && c.bottom<6.8 && c.minX<9.5 && c.maxX>7.5 && c.minZ<-10.8 && c.maxZ>-12.8 && !office.elevator.colliders.includes(c))) throw Error('Fixed solid inside reserved elevator shaft');
        }
      }
      return {pbr:mapped.length, meeting:[board.x,board.y,board.z], door:true};
    });
    assert.ok(result.pbr>=5); assert.ok(result.door); assert.ok(result.meeting[0]<0);
  } finally { await page.close(); }
});
