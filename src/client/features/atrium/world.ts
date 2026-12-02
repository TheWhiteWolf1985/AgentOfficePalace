import * as THREE from 'three';
import { ATRIUM_COLLIDERS, ATRIUM_DATA, ATRIUM_SEATING } from '../../../shared/atrium';
import { ELEVATOR, FLOOR } from '../../../shared/layout';
import { LOBBY_NAME } from '../../../shared/rooftop';
import { prepareAtrium } from '../../world/atrium-materials';
import { industrialLighting } from '../../world/industrial-materials';
import { buildReceptionStaff } from '../../world/character/reception-staff';
import { buildCompanyExterior } from '../../world/company-exterior';
import { buildElevator } from '../../world/elevator';
import { model } from '../../world/models';
import { batchStaticMeshes } from '../../world/static-batches';
import type { NightParts } from '../../world/outside';
import type { Collider, Interactable } from '../../world/types';

export function buildAtrium(night: NightParts) {
  const asset = model('atrium');
  if (!asset) throw new Error('The atrium model is unavailable');
  const group = new THREE.Group();
  group.name = 'atrium';
  prepareAtrium(asset.scene);
  batchStaticMeshes(asset.scene, new Set([ATRIUM_DATA.logo.surface]));
  group.add(asset.scene);
  group.add(buildReceptionStaff(name => model(name)?.scene ?? null));
  const colliders: Collider[] = ATRIUM_COLLIDERS.map((c) => ({ ...c }));
  colliders.push({ minX: ELEVATOR.x-ELEVATOR.width/2, maxX: ELEVATOR.x+ELEVATOR.width/2, minZ: FLOOR.minZ, maxZ: FLOOR.minZ+ELEVATOR.depth, bottom: -0.3, top: 0 });
  const elevator = buildElevator(ATRIUM_DATA.height);
  elevator.setSign(LOBBY_NAME);
  group.add(elevator.group);
  colliders.push(...elevator.colliders);
  const interactables: Interactable[] = [elevator.interactable];
  const targets = new THREE.Group();
  for (const seat of ATRIUM_SEATING) {
    const it: Interactable = { kind: 'seat', seatId: seat.id, x: seat.x, y: 0, z: seat.z, radius: 1.7 };
    interactables.push(it);
    const target = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.5, 1.7), new THREE.MeshBasicMaterial({ visible: false }));
    target.position.set(seat.x, seat.hips, seat.z);
    target.userData.interact = it;
    targets.add(target);
  }
  group.add(targets);
  const exterior = buildCompanyExterior(night, true);
  group.add(exterior.group, industrialLighting(ATRIUM_DATA.height));
  return { group, colliders, interactables, elevator, exterior, pickables: [asset.scene, elevator.group, targets] };
}
