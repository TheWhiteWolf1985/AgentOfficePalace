"""Regression checks for the textured shell importer, without Blender or a browser."""
from copy import deepcopy
import json
import struct
import unittest
from industrial_glb import split_shaft
from static_glb import pack_static_nodes


class IndustrialGlbTest(unittest.TestCase):
    def test_shell_retains_color_and_normal_images_but_drops_unrelated_equipment_texture(self):
        parts = [struct.pack('<9f', 0, 0, 0, 1, 0, 0, 0, 1, 0),
                 struct.pack('<6f', 0, 0, 1, 0, 0, 1), b'color-data-0', b'normal-data0', b'equipment-00']
        binary = b''.join(parts)
        offset = 0
        views = []
        for part in parts:
            views.append(dict(buffer=0, byteOffset=offset, byteLength=len(part)))
            offset += len(part)
        doc = dict(asset=dict(version='2.0'), scene=0, scenes=[dict(nodes=[0, 1])],
                   nodes=[dict(name='wall', mesh=0), dict(name='equipment', mesh=1)],
                   meshes=[dict(primitives=[dict(attributes=dict(POSITION=0, TEXCOORD_0=1), material=i)]) for i in [0, 1]],
                   materials=[dict(name='wall-pbr', pbrMetallicRoughness=dict(baseColorTexture=dict(index=0)), normalTexture=dict(index=1)),
                              dict(name='equipment-only', pbrMetallicRoughness=dict(baseColorTexture=dict(index=2)))],
                   textures=[dict(source=i) for i in range(3)],
                   images=[dict(name=name, mimeType='image/png', bufferView=i+2) for i, name in enumerate(['color', 'normal', 'unused'])],
                   accessors=[dict(bufferView=0, componentType=5126, count=3, type='VEC3', min=[0, 0, 0], max=[1, 1, 0]),
                              dict(bufferView=1, componentType=5126, count=3, type='VEC2')],
                   buffers=[dict(byteLength=len(binary))], bufferViews=views)
        original = deepcopy(doc)
        result = pack_static_nodes(doc, binary, {0})
        size = struct.unpack_from('<I', result, 12)[0]
        packed = json.loads(result[20:20+size])
        payload = result[28+size:]
        self.assertEqual(doc, original, 'source metadata is read-only')
        self.assertEqual([n['name'] for n in packed['nodes']], ['wall'])
        self.assertEqual([i['name'] for i in packed['images']], ['color', 'normal'])
        self.assertEqual(len(packed['materials']), 1)
        self.assertEqual(packed['materials'][0]['normalTexture']['index'], 1)
        for image, expected in zip(packed['images'], parts[2:4]):
            view = packed['bufferViews'][image['bufferView']]
            self.assertEqual(payload[view['byteOffset']:view['byteOffset']+view['byteLength']], expected)
        self.assertNotIn(parts[4], payload)

    def test_floor_and_ceiling_keep_support_on_both_sides_without_filling_the_shaft(self):
        shaft = dict(minX=7.2, maxX=9.8, minZ=-13.3, maxZ=-10.6)
        for bottom, top in [(-.3, 0), (6.8, 7.1)]:
            parts = split_shaft(dict(minX=-18.3, maxX=18.3, minZ=-13.3, maxZ=13.3, bottom=bottom, top=top), shaft)
            contains = lambda x, z: any(c['minX'] < x < c['maxX'] and c['minZ'] < z < c['maxZ'] for c in parts)
            self.assertFalse(contains(8.5, -12))
            self.assertTrue(contains(6, -12))
            self.assertTrue(contains(11, -12))
            self.assertTrue(contains(8.5, -9))


if __name__ == '__main__':
    unittest.main()
