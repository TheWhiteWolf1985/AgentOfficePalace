import type * as THREE from 'three';
import { attachReceptionSign } from './reception-sign';
import { prepareIndustrial } from './industrial-materials';

/** Preserve delivered PBR, transparency and logo UVs, then bind the existing shared sign. */
export function prepareAtrium(root: THREE.Object3D) {
  prepareIndustrial(root);
  attachReceptionSign(root);
}
