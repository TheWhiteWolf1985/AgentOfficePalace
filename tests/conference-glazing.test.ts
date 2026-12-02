import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { applyConferenceGlazing } from '../src/client/world/conference-glazing.js';

test('all delivered exterior windows show through, while frames and interior materials are preserved', async () => {
  const file = readFileSync(new URL('../src/client/models/conference_room.glb', import.meta.url));
  const bytes = file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
  const { scene } = await new GLTFLoader().register(() => ({name:'geometry-only-images',loadTexture:async()=>new THREE.Texture()})).parseAsync(bytes, '');
  const before = new Map<THREE.Mesh, THREE.MeshStandardMaterial>();
  scene.traverse(node => { if (node instanceof THREE.Mesh) before.set(node, node.material as THREE.MeshStandardMaterial); });
  applyConferenceGlazing(scene);
  let windows = 0, textured = 0;
  for (const [node, original] of before) {
    const mat = node.material as THREE.MeshStandardMaterial;
    assert.ok(mat.isMeshStandardMaterial, node.name);
    assert.notEqual(mat, original);
    assert.equal(mat.name, original.name);
    assert.deepEqual(mat.color, original.color);
    for (const key of ['map','normalMap','roughnessMap','metalnessMap','emissiveMap'] as const) assert.equal(mat[key],original[key]);
    assert.equal(mat.roughness,original.roughness);assert.equal(mat.metalness,original.metalness);
    assert.equal(mat.transparent,original.transparent);assert.equal(mat.opacity,original.opacity);
    if(mat.normalMap) textured++;
    if (/^window_(west|east|south)_\d/.test(node.name)) {
      windows++;
      assert.ok(mat.transparent && Math.abs(mat.opacity-.12)<1e-6);
    }
    assert.equal(mat.depthWrite, !mat.transparent);
    assert.equal(node.castShadow, !mat.transparent);
    assert.ok(!node.name.startsWith('window_reflection_'));
  }
  assert.equal(windows,20);assert.ok(textured>0);
});
