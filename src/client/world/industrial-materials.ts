import * as THREE from 'three';

/** Preserve every PBR map and glTF color space; clones belong to this room instance. */
export function prepareIndustrial(root: THREE.Object3D) {
  const materials = new Map<THREE.Material, THREE.Material>();
  root.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return;
    const prepare = (source: THREE.Material) => {
      let copy = materials.get(source);
      if (!copy) {
        copy = source.clone();
        copy.userData.outlineParameters = { visible: false };
        if (copy.transparent) copy.depthWrite = false;
        materials.set(source, copy);
      }
      return copy;
    };
    node.material = Array.isArray(node.material) ? node.material.map(prepare) : prepare(node.material);
    const transparent = (Array.isArray(node.material) ? node.material : [node.material]).some(m => m.transparent);
    node.castShadow = !transparent;
    node.receiveShadow = true;
    if (transparent) node.renderOrder = 1;
  });
}

/** Bounded interior fill for the opaque ceilings, independent of the exterior day/night cycle. */
export function industrialLighting(height: number) {
  const group = new THREE.Group(); group.name = 'industrial-interior-lighting';
  group.add(new THREE.AmbientLight('#fff4e6', .8));
  const fill = new THREE.DirectionalLight('#fff8ed', 1.6);
  fill.position.set(-5, height - .3, -2);
  fill.target.position.set(1, 0, 3);
  group.add(fill, fill.target);
  return group;
}
