import type * as THREE from 'three';
import { prepareIndustrial } from './industrial-materials';

/** Use the delivered transparent PBR glass in the room and its exterior. */
export function applyConferenceGlazing(root: THREE.Object3D) {
  prepareIndustrial(root);
}
