import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
import uuid
import zipfile
import hashlib

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('packer', ROOT / 'scripts/pack-codex-plugin.py')
packer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(packer)


class PluginPackage(unittest.TestCase):
    def test_roundtrip_inventory_and_instance(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'plugin.zip'
            instance = str(uuid.uuid4())
            packer.build(path, 'https://192.0.2.1:8444/mcp', instance)
            with zipfile.ZipFile(path) as archive:
                files = {name.removeprefix('agent-office-palace/'): archive.read(name) for name in archive.namelist()}
            inventory = json.loads(files.pop('checksums.json'))['files']
            self.assertEqual(inventory, {name: hashlib.sha256(raw).hexdigest() for name, raw in files.items()})
            mcp = json.loads(files['.mcp.json'])['mcpServers']['office']
            self.assertEqual(mcp['http_headers']['X-AOP-Instance'], instance)
            self.assertEqual(mcp['url'], 'https://192.0.2.1:8444/mcp')
            self.assertEqual(mcp['bearer_token_env_var'], 'AOP_REQUEST_TOKEN')
            self.assertEqual(len(mcp['enabled_tools']), 8)
            self.assertNotIn('private/requester.json', files)
            self.assertNotIn('http_headers_helper', mcp)

    def test_generic_package_is_unconfigured_and_reproducible(self):
        with tempfile.TemporaryDirectory() as directory:
            a, b = [Path(directory) / name for name in ['a.zip', 'b.zip']]
            packer.build(a); packer.build(b)
            self.assertEqual(a.read_bytes(), b.read_bytes())
            with self.assertRaises(ValueError):
                packer.build(a)

    def test_rejects_untrusted_endpoint_shapes(self):
        for url in ['http://example.test/mcp', 'https://user:pass@example.test/mcp', 'https://example.test/mcp?token=secret', 'https://example.test/admin', 'https://example.test/mcp#fragment', 'https://example.test:bad/mcp', 'https://exam\nple.test/mcp']:
            with self.subTest(url=url), tempfile.TemporaryDirectory() as directory, self.assertRaises(ValueError):
                packer.build(Path(directory) / 'plugin.zip', url, str(uuid.uuid4()))

    def test_rejects_private_material_as_certificate(self):
        with tempfile.TemporaryDirectory() as directory:
            ca = Path(directory) / 'ca.pem'; ca.write_text('-----BEGIN PRIVATE KEY-----\nsecret\n-----END PRIVATE KEY-----\n')
            with self.assertRaises(ValueError):
                packer.build(Path(directory) / 'plugin.zip', ca=ca)


if __name__ == '__main__':
    unittest.main()
