import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Raycaster, Vector3 } from 'three';
import { stepTo } from '../src/client/player/collide.js';
import { buildElevator } from '../src/client/world/elevator.js';
import { ELEVATOR, ELEVATOR_FRONT, FLOOR, SLAB, STREET_Y, WALL_HEIGHT, streetBelow } from '../src/shared/layout.js';
import { ATRIUM_DATA } from '../src/shared/atrium-data.js';
import { CONFERENCE_DATA } from '../src/shared/conference-room-data.js';
import { SERVER_ROOM_DATA } from '../src/shared/server-room-data.js';

for (const [stop, height] of [['office', WALL_HEIGHT], ['atrium', ATRIUM_DATA.height],
  ['server room', SERVER_ROOM_DATA.height], ['meeting room', CONFERENCE_DATA.height]] as const) {
  for (const imported of [false, true]) test(`${stop}: the lift back remains solid with ${imported ? 'imported' : 'built'} car and moving doors`, () => {
    const car = imported ? new Group() : undefined;
    if (car) for (const name of ['anta_ascensore_sx', 'anta_ascensore_dx']) {
      const leaf = new Group(); leaf.name = name; car.add(leaf);
    }
    const lift = buildElevator(height, car);
    for (const floorY of [0, 6, 12, streetBelow(0)]) {
      lift.setFloor(floorY);
      for (const open of [false, true]) {
        lift.setOpen(open); lift.update(1);
        for (const dx of [-.6, 0, .6]) for (const stride of [.02, .18, .4]) {
          const body = { pos: new Vector3(ELEVATOR.x + dx, floorY, FLOOR.minZ + .8), colliders: lift.colliders, grounded: true, stepOffset: 0 };
          for (let n = 0; n < 100; n++) stepTo(body, body.pos.x, body.pos.z - stride);
          assert.ok(body.pos.z >= FLOOR.minZ + .32 - 1e-4, `escaped behind ${stop}: z=${body.pos.z}`);
          const stopped = body.pos.z;
          stepTo(body, body.pos.x, body.pos.z + .2);
          assert.ok(body.pos.z > stopped + .19, 'can turn back toward the door');
          assert.equal(body.pos.y, floorY);
        }
      }
      lift.group.updateMatrixWorld(true);
      const rear = lift.group.getObjectByName('elevator-back-wall');
      assert.ok(rear, 'the collision has a matching visible wall');
      const ray = new Raycaster(new Vector3(ELEVATOR.x, floorY + 1.3, FLOOR.minZ + .7), new Vector3(0, 0, -1), 0, 1);
      assert.ok(ray.intersectObject(rear).some(hit => Math.abs(hit.point.z - FLOOR.minZ) < 1e-4));
    }
  });
}

test('an open office lift has a level, walkable threshold above a closed lower stop', () => {
  const office = buildElevator();
  const lower = buildElevator(-SLAB - STREET_Y);
  for (const index of [0, 1, 4]) {
    lower.setFloor(streetBelow(index));
    const colliders = [...office.colliders, ...lower.colliders];
    const start = ELEVATOR_FRONT - 1;
    const end = ELEVATOR_FRONT + 1;
    const body = { pos: new Vector3(ELEVATOR.x, 0, start), colliders, grounded: true, stepOffset: 0 };
    const walk = (direction: number) => {
      for (let i = 0; i < 40; i++) stepTo(body, body.pos.x, body.pos.z + direction * 0.05);
    };
    office.setOpen(false);
    office.update(1);
    walk(1);
    assert.ok(body.pos.z < ELEVATOR_FRONT);
    body.pos.z = start;
    office.setOpen(true);
    office.update(1);
    walk(1);
    assert.ok(Math.abs(body.pos.z - end) < 1e-6);
    walk(-1);
    assert.ok(Math.abs(body.pos.z - start) < 1e-6);
    assert.equal(body.pos.y, 0);
  }
  office.group.updateMatrixWorld(true);
  const ray = new Raycaster(new Vector3(ELEVATOR.x, 0.12, ELEVATOR_FRONT + 0.5), new Vector3(0, 0, -1), 0, 1);
  assert.equal(ray.intersectObject(office.group, true).length, 0, 'no kick plate across the open door');
});
