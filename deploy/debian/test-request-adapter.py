import io
import json
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest

HERE = Path(__file__).parent
launcher = runpy.run_path(str(HERE / 'request-adapter.py'))
images = runpy.run_path(str(HERE / 'check-images.py'))
delivery = runpy.run_path(str(HERE / 'check-delivery.py'))


class RequestAdapterTest(unittest.TestCase):
    def test_explicit_launch_has_only_dedicated_socket_and_loopback_port(self):
        with tempfile.TemporaryDirectory() as tmp:
            cmd = launcher['command']('aop-requests:release-' + 'a' * 40, str(Path(tmp).resolve()))
            self.assertIn('1000:1000', cmd)
            self.assertIn('--read-only', cmd)
            self.assertIn('--cap-drop=ALL', cmd)
            self.assertIn('127.0.0.1:4620:4620', cmd)
            self.assertEqual(cmd.count('--mount'), 1)
            self.assertIn('dst=/run/backend,readonly', cmd[cmd.index('--mount') + 1])
            for forbidden in ('docker.sock', 'accounts.json', 'TOKEN=', 'PASSWORD=', '--privileged'):
                self.assertNotIn(forbidden, ' '.join(cmd))

    def test_invalid_images_mounts_and_ports_are_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            for image, directory, port in [('latest', tmp, 4620), ('aop-requests:release-' + 'a' * 40, '../relative', 4620),
                                           ('aop-requests:release-' + 'a' * 40, tmp, 443)]:
                with self.assertRaises(ValueError):
                    launcher['command'](image, directory, port)

    def archive(self, root, third, private=False):
        archive = root / 'images.tgz'
        def add(tar, name, data):
            info = tarfile.TarInfo(name); info.size = len(data); tar.addfile(info, io.BytesIO(data))
        layer = io.BytesIO()
        with tarfile.open(fileobj=layer, mode='w') as t:
            if private:
                add(t, 'runtime/operations.sqlite3-wal', b'private-fixture')
            else:
                add(t, 'opt/adapter/server.mjs', b'export {}')
        count = 2 if third is None else 3
        manifest = []
        with tarfile.open(archive, 'w:gz') as t:
            for i in range(count):
                config = json.dumps({'config': {'Env': ['NODE_ENV=production']}}).encode()
                add(t, f'{i}.json', config)
                add(t, f'{i}/layer.tar', layer.getvalue())
                manifest.append({'Config': f'{i}.json', 'Layers': [f'{i}/layer.tar'],
                                 'RepoTags': [third if i == 2 else f'base-{i}:fixture']})
            add(t, 'manifest.json', json.dumps(manifest).encode())
        return archive

    def test_backward_compatible_two_images_and_clean_three_images(self):
        for third in (None, 'aop-requests:release-' + 'a' * 40):
            with tempfile.TemporaryDirectory() as tmp:
                images['check'](self.archive(Path(tmp), third))

    def test_third_image_cannot_hide_operational_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                images['check'](self.archive(Path(tmp), 'aop-requests:release-' + 'a' * 40, True))

    def test_unidentified_third_image_is_not_accepted(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                images['check'](self.archive(Path(tmp), 'unrelated:latest'))

    def test_private_request_files_cannot_enter_application_package(self):
        for name in ('operations.sqlite3', 'operations.sqlite3-wal', 'operations.sqlite3-shm', 'grants.json', 'tracker-token'):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                for item in delivery['TOP'] - {'bin', 'dist'}:
                    (root / item).write_text('fixture')
                (root / 'bin').mkdir(); (root / 'dist/public').mkdir(parents=True)
                delivery['check'](root, set())
                (root / 'dist/public' / name).write_text('fixture-private')
                with self.assertRaises(ValueError):
                    delivery['check'](root, set())


if __name__ == '__main__':
    unittest.main()
