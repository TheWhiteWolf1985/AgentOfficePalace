"""Read delivered glTF transforms without Blender or changing the source assets."""
import hashlib
import itertools
import json
import math
from pathlib import Path
import struct

IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]


def typescript_data(name, data, comment):
    """Keep generated registries one record per line, like the other model contracts."""
    compact = lambda value: json.dumps(value, ensure_ascii=False, separators=(',', ':'))
    lines = [comment, 'export const ' + name + ' = {']
    for key, value in data.items():
        if isinstance(value, list):
            lines += ['  ' + key + ': ['] + ['    ' + compact(item) + ',' for item in value] + ['  ],']
        elif isinstance(value, dict):
            lines += ['  ' + key + ': {'] + ['    ' + compact(k) + ':' + compact(v) + ',' for k, v in value.items()] + ['  },']
        else:
            lines += ['  ' + key + ': ' + compact(value) + ',']
    return '\n'.join(lines + ['} as const;', ''])


def multiply(a, b):
    return [sum(a[k * 4 + r] * b[c * 4 + k] for k in range(4)) for c in range(4) for r in range(4)]


def transform(m, p):
    return [sum(m[k * 4 + r] * (*p, 1)[k] for k in range(4)) for r in range(3)]


def local_matrix(node):
    if 'matrix' in node:
        return node['matrix']
    x, y, z, w = node.get('rotation', [0, 0, 0, 1])
    sx, sy, sz = node.get('scale', [1, 1, 1])
    tx, ty, tz = node.get('translation', [0, 0, 0])
    return [(1-2*(y*y+z*z))*sx, 2*(x*y+z*w)*sx, 2*(x*z-y*w)*sx, 0,
            2*(x*y-z*w)*sy, (1-2*(x*x+z*z))*sy, 2*(y*z+x*w)*sy, 0,
            2*(x*z+y*w)*sz, 2*(y*z-x*w)*sz, (1-2*(x*x+y*y))*sz, 0,
            tx, ty, tz, 1]


class Asset:
    def __init__(self, path):
        self.path = Path(path)
        self.raw = self.path.read_bytes()
        assert struct.unpack_from('<4sII', self.raw) == (b'glTF', 2, len(self.raw)), path
        size, kind = struct.unpack_from('<I4s', self.raw, 12)
        assert kind == b'JSON'
        self.gltf = json.loads(self.raw[20:20+size])
        self.binary = self.raw[28+size:]
        assert len(self.gltf['buffers']) == 1 and 'uri' not in self.gltf['buffers'][0]
        assert not self.gltf.get('skins') and not self.gltf.get('animations')
        assert all('bufferView' in image and 'uri' not in image for image in self.gltf.get('images', []))
        self.nodes = self.gltf['nodes']
        self.by_name = {n['name']: i for i, n in enumerate(self.nodes)}
        self.parents = {child: i for i, n in enumerate(self.nodes) for child in n.get('children', [])}
        self.matrices = {}
        for i in range(len(self.nodes)):
            self.matrix(i)

    def matrix(self, i):
        if i not in self.matrices:
            self.matrices[i] = multiply(self.matrix(self.parents[i]), local_matrix(self.nodes[i])) if i in self.parents else local_matrix(self.nodes[i])
        return self.matrices[i]

    def descendants(self, i):
        return [i] + [j for child in self.nodes[i].get('children', []) for j in self.descendants(child)]

    def bounds(self, i, children=True):
        points = []
        for j in self.descendants(i) if children else [i]:
            node = self.nodes[j]
            if 'mesh' not in node:
                continue
            for primitive in self.gltf['meshes'][node['mesh']]['primitives']:
                pos = self.gltf['accessors'][primitive['attributes']['POSITION']]
                points += [transform(self.matrix(j), p) for p in itertools.product(*zip(pos['min'], pos['max']))]
        assert points, self.nodes[i]['name']
        return [[min(p[k] for p in points) for k in range(3)], [max(p[k] for p in points) for k in range(3)]]

    def surface(self, name):
        i = self.by_name[name]
        node, m = self.nodes[i], self.matrix(i)
        primitive = self.gltf['meshes'][node['mesh']]['primitives'][0]
        assert 'TEXCOORD_0' in primitive['attributes'], name
        pos = self.gltf['accessors'][primitive['attributes']['POSITION']]
        center = transform(m, [(a+b)/2 for a, b in zip(pos['min'], pos['max'])])
        return dict(node=name, x=round(center[0], 6), y=round(center[1], 6), z=round(center[2], 6),
                    width=round((pos['max'][0]-pos['min'][0])*math.sqrt(sum(m[k]**2 for k in range(3))), 6),
                    height=round((pos['max'][1]-pos['min'][1])*math.sqrt(sum(m[4+k]**2 for k in range(3))), 6),
                    rotY=round(math.atan2(m[8], m[10]), 8))

    @property
    def sha256(self):
        return hashlib.sha256(self.raw).hexdigest()


def box(bounds, name=''):
    lo, hi = bounds
    return dict(id=name, minX=round(lo[0], 5), maxX=round(hi[0], 5), minZ=round(lo[2], 5), maxZ=round(hi[2], 5), bottom=round(lo[1], 5), top=round(hi[1], 5))


def split_shaft(c, shaft):
    """A slab's AABB must never turn the reserved elevator opening into solid ground."""
    x0, x1 = max(c['minX'], shaft['minX']), min(c['maxX'], shaft['maxX'])
    z0, z1 = max(c['minZ'], shaft['minZ']), min(c['maxZ'], shaft['maxZ'])
    if x0 >= x1 or z0 >= z1:
        return [c]
    out = []
    for a, b, d, e in [(c['minX'], x0, c['minZ'], c['maxZ']), (x1, c['maxX'], c['minZ'], c['maxZ']),
                       (x0, x1, c['minZ'], z0), (x0, x1, z1, c['maxZ'])]:
        if b-a > .001 and e-d > .001:
            out.append(dict(c, minX=a, maxX=b, minZ=d, maxZ=e))
    return out


def verify_inventory(source, inventory, path_key='path'):
    rows = json.loads((source / inventory).read_text(encoding='utf-8-sig'))
    if isinstance(rows, dict):
        rows = rows.get('files', rows)
    if isinstance(rows, dict):
        rows = [dict(value, **{path_key: key}) for key, value in rows.items()]
    for row in rows:
        path = (source / row[path_key]).resolve()
        assert path.is_relative_to(source.resolve())
        raw = path.read_bytes()
        assert hashlib.sha256(raw).hexdigest() == row['sha256'], path
        if 'bytes' in row:
            assert len(raw) == row['bytes'], path
