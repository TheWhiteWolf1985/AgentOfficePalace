import io
import json
from pathlib import Path
import runpy
import tarfile
import tempfile
import unittest
import sqlite3
import os
import subprocess
from types import SimpleNamespace
from unittest.mock import patch

HERE = Path(__file__).parent
launcher = runpy.run_path(str(HERE / 'request-adapter.py'))
images = runpy.run_path(str(HERE / 'check-images.py'))
delivery = runpy.run_path(str(HERE / 'check-delivery.py'))
state = runpy.run_path(str(HERE / 'request-state.py'))


class DockerInspectionTest(unittest.TestCase):
    def row(self):
        return {'Id': 'a' * 64, 'Config': {'Labels': {'io.agentoffice.requests': '1'}}}

    def test_successful_empty_inventory_is_absence(self):
        with patch.object(subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout='')) as run:
            self.assertIsNone(launcher['inspect']('aop-request-adapter'))
        self.assertEqual(run.call_args.args[0][:4], ['docker', 'ps', '--all', '--no-trunc'])
        self.assertIn('name=^/aop\\-request\\-adapter$', run.call_args.args[0])
        run.assert_called_once()

    def test_daemon_error_is_never_reported_as_absence(self):
        for error in ('daemon unavailable', 'access denied', 'localized error'):
            with self.subTest(error=error), patch.object(subprocess, 'run', return_value=SimpleNamespace(returncode=1, stdout='', stderr=error)) as run:
                with self.assertRaisesRegex(RuntimeError, 'inventory unavailable'):
                    launcher['inspect']('aop-request-adapter')
                run.assert_called_once()

    def test_inventory_must_identify_exactly_one_full_container_id(self):
        for value in ('short-id\n', 'a' * 64 + '\n' + 'b' * 64 + '\n'):
            with self.subTest(value=value), patch.object(subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout=value)):
                with self.assertRaisesRegex(ValueError, 'inventory'):
                    launcher['inspect']('aop-request-adapter')

    def test_inspection_failure_after_inventory_remains_uncertain(self):
        results = [SimpleNamespace(returncode=0, stdout='a' * 64 + '\n'), SimpleNamespace(returncode=1, stdout='', stderr='not available')]
        with patch.object(subprocess, 'run', side_effect=results):
            with self.assertRaisesRegex(RuntimeError, 'inspection unavailable'):
                launcher['inspect']('aop-request-adapter')

    def test_inspected_identity_and_owner_must_match_inventory(self):
        for row in (self.row(), {**self.row(), 'Id': 'b' * 64}, {'Id': 'a' * 64, 'Config': {'Labels': {}}}):
            results = [SimpleNamespace(returncode=0, stdout='a' * 64 + '\n'), SimpleNamespace(returncode=0, stdout=json.dumps([row]))]
            with self.subTest(row=row), patch.object(subprocess, 'run', side_effect=results) as run:
                if row == self.row():
                    self.assertEqual(launcher['inspect']('aop-request-adapter'), row)
                    self.assertEqual(run.call_args.args[0], ['docker', 'inspect', '--type', 'container', 'a' * 64])
                else:
                    with self.assertRaisesRegex(ValueError, 'Unowned'):
                        launcher['inspect']('aop-request-adapter')


@unittest.skipIf(os.name != 'posix', 'Private Linux adapter state')
class AdapterRecoveryTest(unittest.TestCase):
    def fixture(self, root):
        folder = root / 'state'; folder.mkdir(mode=0o700)
        old = dict(name='aop-request-adapter', port=4620, socket_dir=str(root), image='aop-requests:release-' + 'a' * 40)
        file = folder / 'state.json'; file.write_text(json.dumps(old)); file.chmod(0o600)
        return folder, old, file.read_bytes()

    def test_daemon_outage_preserves_enabled_identity_and_retry_succeeds(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder, old, original = self.fixture(Path(tmp))
            with patch.object(subprocess, 'run', return_value=SimpleNamespace(returncode=1, stdout='', stderr='daemon unavailable')):
                with self.assertRaisesRegex(RuntimeError, 'inventory unavailable'):
                    launcher['switch_locked'](folder, 'aop-requests:release-' + 'b' * 40)
            self.assertEqual((folder / 'state.json').read_bytes(), original)
            self.assertFalse((folder / 'pending.json').exists())
            row = {'Id': 'c' * 64, 'Config': {'Image': old['image'], 'Labels': {'io.agentoffice.requests': '1'}}, 'State': {'Running': True, 'Health': {'Status': 'healthy'}}}
            def available(args, **kwargs):
                if args[:2] == ['docker', 'ps']:
                    return SimpleNamespace(returncode=0, stdout='' if 'previous' in args[5] else 'c' * 64 + '\n')
                self.assertEqual(args, ['docker', 'inspect', '--type', 'container', 'c' * 64])
                return SimpleNamespace(returncode=0, stdout=json.dumps([row]))
            with patch.object(subprocess, 'run', side_effect=available):
                launcher['switch_locked'](folder, old['image'])
            self.assertEqual((folder / 'state.json').read_bytes(), original)
            self.assertFalse((folder / 'pending.json').exists())

    def test_missing_enabled_container_never_records_unknown_previous_id(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder, old, original = self.fixture(Path(tmp))
            with patch.object(subprocess, 'run', return_value=SimpleNamespace(returncode=0, stdout='')) as run:
                with self.assertRaisesRegex(ValueError, 'Enabled adapter container missing'):
                    launcher['switch_locked'](folder, 'aop-requests:release-' + 'b' * 40)
            self.assertTrue(all(call.args[0][:2] == ['docker', 'ps'] for call in run.call_args_list))
            self.assertEqual((folder / 'state.json').read_bytes(), original)
            self.assertFalse((folder / 'pending.json').exists())


@unittest.skipIf(os.name != 'posix', 'Private Linux operational state')
class RequestStateTest(unittest.TestCase):
    def fixture(self, root):
        data, target = root / 'data', root / 'target'
        (data / 'requests').mkdir(parents=True, mode=0o700)
        target.mkdir()
        (target / 'package.json').write_text(json.dumps(dict(agentOfficeRequestContract=1, agentOfficeOperationalSchema=1, agentOfficeControlledRequests=True)))
        file = data / 'requests/operations.sqlite3'
        with sqlite3.connect(file) as db:
            db.executescript("pragma user_version=1; create table effects(id text,state text); insert into effects values('receipt','done');")
        return data, target, file

    def test_backup_is_consistent_private_and_does_not_restore_later_receipts(self):
        with tempfile.TemporaryDirectory() as tmp:
            data, target, file = self.fixture(Path(tmp))
            backup = state['prepare'](data, target, True)
            self.assertEqual(backup.stat().st_mode & 0o077, 0)
            with sqlite3.connect(file) as db:
                db.execute("insert into effects values('later','done')")
            with sqlite3.connect(backup) as db:
                self.assertEqual(db.execute('select count(*) from effects').fetchone()[0], 1)
            with sqlite3.connect(file) as db:
                self.assertEqual(db.execute('select count(*) from effects').fetchone()[0], 2)

    def test_uncertain_effects_and_unsupported_downgrades_are_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            data, target, file = self.fixture(Path(tmp))
            with sqlite3.connect(file) as db:
                db.execute("update effects set state='uncertain'")
            with self.assertRaises(ValueError):
                state['prepare'](data, target, True)
            with sqlite3.connect(file) as db:
                db.execute("update effects set state='done';")
                db.execute('pragma user_version=2')
            with self.assertRaises(ValueError):
                state['prepare'](data, target, True)
            (target / 'package.json').write_text('{}')
            with self.assertRaises(ValueError):
                state['prepare'](data, target)

    def test_clean_installation_never_creates_operational_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp);target = root / 'target';target.mkdir();(target / 'package.json').write_text('{}')
            self.assertIsNone(state['prepare'](root / 'absent', target))
            self.assertFalse((root / 'absent').exists())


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
                add(t, 'runtime/'+(private if isinstance(private,str) else 'operations.sqlite3-wal'), b'private-fixture')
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
        for name in ('operations.sqlite3-wal','audit-token','requester.json','executors.json','configuration.json'):
            with self.subTest(name=name), tempfile.TemporaryDirectory() as tmp:
                with self.assertRaises(ValueError):
                    images['check'](self.archive(Path(tmp), 'aop-requests:release-' + 'a' * 40, name))

    def test_unidentified_third_image_is_not_accepted(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                images['check'](self.archive(Path(tmp), 'unrelated:latest'))

    def test_private_request_files_cannot_enter_application_package(self):
        for name in ('operations.sqlite3', 'operations.sqlite3-wal', 'operations.sqlite3-shm', 'grants.json', 'tracker-token','audit-token','requester.json','executors.json','configuration.json'):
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
