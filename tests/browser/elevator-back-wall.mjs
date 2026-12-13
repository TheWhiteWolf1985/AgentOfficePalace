import assert from 'node:assert/strict';
import {after,before,test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {createServer} from 'vite';

let vite,browser,cache;
before(async()=>{
  cache=await mkdtemp(path.join(os.tmpdir(),'aop-lift-'));
  vite=await createServer({configFile:false,cacheDir:cache,logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false}});
  await vite.listen();browser=await chromium.launch({channel:'chrome',headless:true});
});
after(async()=>{await browser?.close();await vite?.close();if(cache)await rm(cache,{recursive:true,force:true});});

test('real office wings and permanent rooms close the rear while keeping the open front walkable',{timeout:120000},async()=>{
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.route('**/lift-regression',r=>r.fulfill({contentType:'text/html',body:'<body></body>'}));
    await page.goto(vite.resolvedUrls.local[0]+'lift-regression');
    const result=await page.evaluate(async()=>{
      const {preloadModels,COMMON_MODELS,OFFICE_MODELS}=await import('/src/client/world/models.ts');
      await preloadModels([...COMMON_MODELS,...OFFICE_MODELS,'atrium','conference_room','server_room']);
      const {buildOffice}=await import('/src/client/world/office/build.ts');
      const {buildAtrium}=await import('/src/client/features/atrium/world.ts');
      const {buildServerRoom}=await import('/src/client/features/server-room/world.ts');
      const {buildRooftop}=await import('/src/client/features/rooftop/world.ts');
      const {createNightParts}=await import('/src/client/world/night.ts');
      const {stepTo,groundAt}=await import('/src/client/player/collide.ts');
      const {ELEVATOR,ELEVATOR_FRONT,FLOOR}=await import('/src/shared/layout.ts');
      const {Vector3}=await import('/node_modules/three/build/three.module.js');
      const office=buildOffice(),rooms=[['atrium',buildAtrium(createNightParts())],['server',buildServerRoom(createNightParts())],['meeting',buildRooftop(createNightParts())]];
      let movements=0,stops=0;
      function check(name,room){
        const lift=room.elevator;
        if(!lift.group.getObjectByName('elevator-back-wall'))throw Error(name+': rear geometry missing');
        for(const open of [false,true]){
          lift.setOpen(open);lift.update(1);
          for(const dx of [-.6,0,.6])for(let z=FLOOR.minZ+.4;z<ELEVATOR_FRONT+(open?.45:-.45);z+=.05){
            if(groundAt(room.colliders,ELEVATOR.x+dx,z,0)!==0)throw Error(name+': unsupported elevator at '+z);
          }
          for(const offset of [-.6,0,.6]){
            const body={pos:new Vector3(ELEVATOR.x+offset,0,FLOOR.minZ+.8),colliders:room.colliders,grounded:true,stepOffset:0};
            for(let i=0;i<60;i++)stepTo(body,body.pos.x,body.pos.z-.18);
            if(body.pos.z<FLOOR.minZ+.32-1e-4)throw Error(name+': escaped behind elevator');movements++;
          }
        }
        const body={pos:new Vector3(ELEVATOR.x,0,ELEVATOR_FRONT+.8),colliders:room.colliders,grounded:true,stepOffset:0};
        for(let i=0;i<32;i++)stepTo(body,body.pos.x,body.pos.z-.05);
        if(Math.abs(body.pos.z-(ELEVATOR_FRONT-.8))>1e-4)throw Error(name+': open threshold blocked');
        for(let i=0;i<32;i++)stepTo(body,body.pos.x,body.pos.z+.05);
        if(Math.abs(body.pos.z-(ELEVATOR_FRONT+.8))>1e-4)throw Error(name+': cannot leave through front');stops++;
      }
      for(const [name,room] of rooms)check(name,room);
      for(const level of [0,1,2]){
        office.setLevel(level,3,[0,1,2]);
        for(const wing of [0,1,2]){office.setWing(wing);check('office '+level+'/'+wing,office);}
      }
      return {stops,movements};
    });
    assert.deepEqual(result,{stops:12,movements:72});assert.deepEqual(errors,[]);
  }finally{await page.close();}
});
