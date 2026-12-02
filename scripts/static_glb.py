"""Pack selected static nodes, retaining only their geometry and embedded PBR resources."""
from copy import deepcopy
import json
import struct


def pack_static_nodes(gltf, binary, selected):
    assert len(gltf['buffers']) == 1 and not any(gltf.get(k) for k in ('animations', 'skins'))
    assert all('bufferView' in image and 'uri' not in image for image in gltf.get('images', []))
    shell = deepcopy(gltf)
    nodes = shell['nodes']
    node_ids = {old: new for new, old in enumerate(sorted(selected))}
    shell['nodes'] = [nodes[i] for i in sorted(selected)]
    for n in shell['nodes']:
        if 'children' in n:
            n['children'] = [node_ids[i] for i in n['children'] if i in selected]
    for scene in shell['scenes']:
        if 'nodes' in scene:
            scene['nodes'] = [node_ids[i] for i in scene['nodes'] if i in selected]
    meshes = sorted({n['mesh'] for n in shell['nodes'] if 'mesh' in n})
    mesh_ids = {old: new for new, old in enumerate(meshes)}
    shell['meshes'] = [shell['meshes'][i] for i in meshes]
    for n in shell['nodes']:
        if 'mesh' in n:
            n['mesh'] = mesh_ids[n['mesh']]
    materials = sorted({p['material'] for m in shell['meshes'] for p in m['primitives'] if 'material' in p})
    material_ids = {old: new for new, old in enumerate(materials)}
    shell['materials'] = [shell.get('materials', [])[i] for i in materials]
    for m in shell['meshes']:
        for p in m['primitives']:
            if 'material' in p:
                p['material'] = material_ids[p['material']]
    def texture_infos(value):
        if not isinstance(value, dict):
            return
        for key, child in value.items():
            if key.lower().endswith('texture') and isinstance(child, dict) and 'index' in child:
                yield child
            elif key != 'extras':
                yield from texture_infos(child)
    infos = [info for m in shell['materials'] for info in texture_infos(m)]
    textures = sorted({info['index'] for info in infos})
    texture_ids = {old: new for new, old in enumerate(textures)}
    for info in infos:
        info['index'] = texture_ids[info['index']]
    shell['textures'] = [shell.get('textures', [])[i] for i in textures]
    images = sorted({t['source'] for t in shell['textures'] if 'source' in t})
    image_ids = {old: new for new, old in enumerate(images)}
    for t in shell['textures']:
        if 'source' in t:
            t['source'] = image_ids[t['source']]
    shell['images'] = [shell.get('images', [])[i] for i in images]
    accessors = set()
    for mesh in shell['meshes']:
        for p in mesh['primitives']:
            accessors.update(p['attributes'].values())
            if 'indices' in p:
                accessors.add(p['indices'])
    accessors = sorted(accessors)
    accessor_ids = {old: new for new, old in enumerate(accessors)}
    shell['accessors'] = [shell['accessors'][i] for i in accessors]
    for mesh in shell['meshes']:
        for p in mesh['primitives']:
            p['attributes'] = {k: accessor_ids[v] for k, v in p['attributes'].items()}
            if 'indices' in p:
                p['indices'] = accessor_ids[p['indices']]
    views = sorted({a['bufferView'] for a in shell['accessors']} | {i['bufferView'] for i in shell['images']})
    view_ids = {old: new for new, old in enumerate(views)}
    shell['bufferViews'] = [shell['bufferViews'][i] for i in views]
    payload = bytearray()
    for view in shell['bufferViews']:
        while len(payload) % 4:
            payload.append(0)
        offset = view.get('byteOffset', 0)
        view['byteOffset'] = len(payload)
        payload += binary[offset:offset + view['byteLength']]
    for a in shell['accessors']:
        assert 'sparse' not in a
        a['bufferView'] = view_ids[a['bufferView']]
    for image in shell['images']:
        image['bufferView'] = view_ids[image['bufferView']]
    for key in ('images', 'textures', 'materials'):
        if not shell.get(key):
            shell.pop(key, None)
    shell['buffers'] = [{'byteLength': len(payload)}]
    json_bytes = json.dumps(shell, separators=(',', ':')).encode()
    json_bytes += b' ' * (-len(json_bytes) % 4)
    payload += b'\0' * (-len(payload) % 4)
    return (struct.pack('<4sII', b'glTF', 2, 28 + len(json_bytes) + len(payload)) +
                   struct.pack('<I4s', len(json_bytes), b'JSON') + json_bytes +
                   struct.pack('<I4s', len(payload), b'BIN\0') + payload)
