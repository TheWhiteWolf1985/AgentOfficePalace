import type * as THREE from 'three';
import { prepareIndustrial } from './industrial-materials';

/** Retain metallic/roughness, normal maps, emissive details and transparent rack/partition glazing. */
export function prepareServerRoom(root: THREE.Object3D) {
  prepareIndustrial(root);
}
