"""Regression tests for the release switch. The system service is exercised on a Debian guest."""
import hashlib
from contextlib import closing
import importlib.util
import json
import os
from pathlib import Path
import re
import tarfile
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('manager', Path(__file__).with_name('agent-office-release.py'))
manager = importlib.util.module_from_spec(spec)
spec.loader.exec_module(manager)


proxy_spec = importlib.util.spec_from_file_location('proxy', Path(__file__).with_name('agent-office-proxy.py'))
proxy = importlib.util.module_from_spec(proxy_spec)
proxy_spec.loader.exec_module(proxy)


gui_spec = importlib.util.spec_from_file_location('office_updates', Path(__file__).with_name('office-updates.py'))
gui = importlib.util.module_from_spec(gui_spec)
gui_spec.loader.exec_module(gui)


class GraphicalUpdateTest(unittest.TestCase):
    def test_candidate_rejects_bad_policy_before_hooks_or_stop(self):
        with patch.object(gui.release, 'requests_config', return_value=Path('/private/request.json')), \
                patch.object(gui.release, 'run', side_effect=ValueError('UNKNOWN_FIELD')) as run:
            with self.assertRaisesRegex(ValueError, 'UNKNOWN_FIELD'):
                gui.install()
            app = Path(gui.__file__).resolve().parents[1]
            run.assert_called_once_with('runuser', '-u', gui.release.USER, '--', app/'bin/node',
                                        app/'dist/server/server/requests/preflight.js',
                                        Path('/private/request.json'), timeout=30)

    def test_failed_probe_does_not_arm_rollback_or_stop_the_service(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            probe = root / 'new/dist/server/server/requests/preflight.js'
            probe.parent.mkdir(parents=True)
            probe.touch()
            with patch.object(manager, 'current', return_value=root/'old'), patch.object(manager, 'ROOT', root), \
                    patch.object(manager, 'preflight_requests', side_effect=ValueError('UNKNOWN_FIELD')), \
                    patch.object(manager, 'start') as start:
                with self.assertRaisesRegex(ValueError, 'UNKNOWN_FIELD'):
                    manager.activate(root/'new')
                start.assert_not_called()
                self.assertFalse((root/'pending').exists())

    def test_candidate_install_prepares_identities_only_for_managed_forgejo(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(gui.release, 'requests_config', return_value=None):
            root = Path(tmp)
            (root / 'forgejo').mkdir()
            with patch.object(gui, 'ETC', root), patch.object(gui, 'UNIT', root), patch.object(gui.release, 'run') as run:
                gui.install()
                run.assert_any_call(gui.sys.executable, '-I', Path(gui.__file__).with_name('office-tunnel.py'))
                provision = (gui.sys.executable, '-I', Path(gui.__file__).with_name('office-forgejo.py'), 'agent-admin', '127.0.0.1')
                order = (gui.sys.executable, '-I', Path(gui.__file__).with_name('office-health.py'), 'install')
                self.assertNotIn(order, [c.args for c in run.call_args_list])
                self.assertNotIn(provision, [c.args for c in run.call_args_list])
                (root / 'forgejo/ready').touch()
                run.reset_mock()
                gui.install()
                self.assertEqual(run.call_args_list[0].args, provision)
                self.assertEqual([c.args for c in run.call_args_list].count(provision), 1)
                self.assertEqual([c.args for c in run.call_args_list].count(order), 1)

    def test_catalog_skips_drafts_old_formats_and_malformed_tags(self):
        def row(tag, draft=False, complete=True):
            return dict(tag_name=tag, prerelease='-rc.' in tag, draft=draft, body=tag,
                        assets=[{'name': a} for a in (manager.ARCHIVE, manager.IMAGE, 'release.json')] if complete else [])
        rows = [row('v0.1.310-rc.12'), row('v0.1.309'), row('v0.1.310-rc.2'), row('v0.1.399', True),
                row('latest'), row('v0.1.402', complete=False)]
        self.assertEqual(gui.newest(rows, 'stable')['tag'], 'v0.1.309')
        self.assertEqual(gui.newest(rows, 'preview')['tag'], 'v0.1.310-rc.12')
        self.assertEqual(gui.newest(rows + [row('v0.1.310')], 'preview')['tag'], 'v0.1.310')

    def test_saved_channel_job_and_exact_target(self):
        tag = 'v0.1.307-rc.9'
        listing = {'latest': {'tag': tag, 'notes': 'Nuovi uffici'}}
        with tempfile.TemporaryDirectory() as tmp, patch.object(gui, 'ETC', Path(tmp)), \
                patch.object(gui, 'installed', return_value='v0.1.306-rc.8'), patch.object(gui, 'catalog', return_value=listing), \
                patch.object(gui.release, 'run') as start:
            self.assertEqual(gui.request({'action':'status'})['channel'], 'stable')
            self.assertEqual(gui.request({'action':'channel','channel':'preview'})['channel'], 'preview')
            with self.assertRaises(ValueError):
                gui.request({'action':'apply','tag':'v0.1.308-rc.10'})
            self.assertEqual(gui.request({'action':'apply','tag':tag})['job']['phase'], 'waiting')
            gui.request({'action':'apply','tag':tag})
            start.assert_called_once()
            with self.assertRaises(ValueError):
                gui.request({'action':'channel','channel':'stable'})

    def test_busy_agent_defers_and_unreachable_activity_never_restarts_office(self):
        import io
        with tempfile.TemporaryDirectory() as tmp, patch.object(gui, 'ETC', Path(tmp)):
            (Path(tmp) / 'activity.env').write_text('AOP_RELEASE_PROBE=abc')
            with patch.object(gui.urllib.request, 'urlopen', side_effect=[io.BytesIO(b'{"busy":1}'), io.BytesIO(b'{"busy":0}')]), patch.object(gui.time, 'sleep') as pause:
                gui.wait_idle()
                pause.assert_called_once()
            with patch.object(gui.urllib.request, 'urlopen', side_effect=OSError):
                with self.assertRaises(OSError):
                    gui.wait_idle()

    def test_import_drain_is_negotiated_and_renewed_before_activation(self):
        import io
        states = [b'{"busy":0,"importDrainSupported":true}', b'{"busy":1,"importDrainSupported":true}',
                  b'{"busy":0,"importDrainSupported":true}', b'{"busy":0,"importDrainSupported":true}']
        with tempfile.TemporaryDirectory() as tmp, patch.object(gui, 'ETC', Path(tmp)):
            (Path(tmp) / 'activity.env').write_text('AOP_RELEASE_PROBE=fixture')
            with patch.object(gui.urllib.request, 'urlopen', side_effect=[io.BytesIO(s) for s in states]) as request, patch.object(gui.time, 'sleep') as pause:
                gui.wait_idle(drain=True)
                self.assertEqual([c.args[0].method for c in request.call_args_list], ['GET','POST','GET','POST'])
                self.assertEqual(request.call_args_list[1].args[0].get_header('X-office-import-drain'), 'hold')
                pause.assert_called_once()
            with patch.object(gui.urllib.request, 'urlopen', return_value=io.BytesIO(b'{"busy":0}')) as request:
                gui.wait_idle(drain=True)
                request.assert_called_once()
                self.assertEqual(request.call_args.args[0].method, 'GET')

    def test_import_drain_release_uses_authenticated_post(self):
        import io
        with tempfile.TemporaryDirectory() as tmp, patch.object(gui, 'ETC', Path(tmp)):
            (Path(tmp) / 'activity.env').write_text('AOP_RELEASE_PROBE=fixture')
            with patch.object(gui.urllib.request, 'urlopen', return_value=io.BytesIO(b'{"busy":0}')) as request:
                gui.activity(False)
                req = request.call_args.args[0]
                self.assertEqual(req.method, 'POST')
                self.assertEqual(req.get_header('X-office-import-drain'), 'release')
                self.assertEqual(req.get_header('X-office-probe'), 'fixture')


class ExplicitUpdateTest(unittest.TestCase):
    def test_explicit_update_requires_a_manual_local_delivery(self):
        import contextlib
        import io
        import sys
        for args in (['update'], ['install', '--from-dir', '/tmp/kit'],
                     ['update', '--scheduled', '--from-dir', '/tmp/kit']):
            with self.subTest(args=args), patch.object(sys, 'argv', ['manager', *args, '--explicit-release']), contextlib.redirect_stderr(io.StringIO()) as error:
                with self.assertRaises(SystemExit) as result:
                    manager.main()
                self.assertEqual(result.exception.code, 2)
                self.assertIn('--explicit-release richiede', error.getvalue())


class ProxyTest(unittest.TestCase):
    def test_selects_assigned_route_source_and_rejects_nonlocal_override(self):
        interfaces = json.dumps([{'addr_info': [{'family': 'inet', 'scope': 'global', 'local': '10.8.6.5'}]}])
        with patch.object(proxy, 'run', side_effect=[interfaces, '[{"prefsrc": "10.8.6.5"}]']):
            self.assertEqual(proxy.address(None), '10.8.6.5')
        with patch.object(proxy, 'run', return_value=interfaces), self.assertRaises(ValueError):
            proxy.address('10.8.6.9')

    def test_forgejo_keeps_other_sections_and_uses_the_external_port(self):
        original = '[server]\nHTTP_PORT = 3000\n\n[database]\nPATH = /some/data.db\n'
        result = proxy.forgejo_settings(original, '10.8.6.5')
        self.assertIn('ROOT_URL = https://10.8.6.5:8443/\n', result)
        self.assertIn('LOCAL_ROOT_URL = http://127.0.0.1:3000/\n', result)
        self.assertTrue(result.endswith('[database]\nPATH = /some/data.db\n'))
        self.assertEqual(proxy.forgejo_settings(result, '10.8.6.5'), result)


class PackageBoundaryTest(unittest.TestCase):
    def test_rejects_runtime_identity_and_private_paths_in_compressed_assets(self):
        import gzip
        import runpy
        policy = runpy.run_path(str(Path(__file__).with_name('check-delivery.py')))
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in policy['TOP'] - {'bin', 'dist'}:
                (root / name).write_text('test')
            (root / 'bin').mkdir()
            public = root / 'dist/public'
            public.mkdir(parents=True)
            policy['check'](root, set())
            secret = public / 'auth.json'
            secret.write_text('{}')
            with self.assertRaises(ValueError):
                policy['check'](root, set())
            secret.unlink()
            private = public / 'shared-codex'
            private.mkdir()
            (private / 'account.json').write_text('{}')
            with self.assertRaises(ValueError):
                policy['check'](root, set())
            (private / 'account.json').unlink()
            private.rmdir()
            (public / 'model.glb.gz').write_bytes(gzip.compress(b'C:/Users/example/Documents/export'))
            with self.assertRaises(ValueError):
                policy['check'](root, set())


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        p = patch.object(manager, 'ROOT', self.root)
        p.start()
        self.addCleanup(p.stop)
        home = patch.object(manager, 'HOME', self.root / 'home')
        home.start()
        self.addCleanup(home.stop)
        self.old, self.new = [self.root / 'releases' / v for v in ('v1.0.1', 'v1.0.2')]
        for d in (self.old, self.new):
            d.mkdir(parents=True)
        manager.link(self.root / 'current', self.old)

    def start(self, target):
        manager.link(self.root / 'current', target)
        if target == self.new:
            raise RuntimeError('Smoke test failed')

    def cached(self):
        manifest = {'image': 'agent', 'pluginTag': 'plugins', 'requestAdapterTag': 'adapter'}
        (self.new / 'release.json').write_text(json.dumps(manifest))
        archive = self.root / 'images.tgz'
        archive.write_bytes(b'checked-image-archive')
        from unittest.mock import Mock
        return SimpleNamespace(target=self.new, manifest=manifest,
                               asset=Mock(return_value=archive))

    def test_cached_release_reloads_all_pruned_images_from_offline_asset(self):
        release = self.cached()
        with patch.object(manager, 'docker', return_value=['docker']), \
                patch.object(manager.subprocess, 'run', return_value=SimpleNamespace(returncode=1)) as inspect, \
                patch.object(manager, 'run') as execute:
            manager.stage(release)
        self.assertEqual(inspect.call_args.args[0], ['docker', 'image', 'inspect', 'agent', 'plugins', 'adapter'])
        self.assertEqual(release.asset.call_args.args[0], manager.IMAGE)
        self.assertEqual(execute.call_args_list[0].args, ('docker', 'load'))
        self.assertEqual(execute.call_args_list[1].args,
                         ('docker', 'image', 'inspect', '--format', '{{.Id}}', 'agent', 'plugins', 'adapter'))
        self.assertEqual(manager.current(), self.old)

    def test_cached_release_with_images_does_not_download_or_replace_application(self):
        release = self.cached()
        with patch.object(manager, 'docker', return_value=['docker']), \
                patch.object(manager.subprocess, 'run', return_value=SimpleNamespace(returncode=0)), \
                patch.object(manager, 'run') as execute:
            manager.stage(release)
        release.asset.assert_not_called()
        execute.assert_not_called()
        self.assertEqual(manager.current(), self.old)

    def test_cached_image_import_failure_keeps_current_release_and_no_pending_switch(self):
        from subprocess import CalledProcessError
        release = self.cached()
        with patch.object(manager, 'docker', return_value=['docker']), \
                patch.object(manager.subprocess, 'run', return_value=SimpleNamespace(returncode=1)), \
                patch.object(manager, 'run', side_effect=CalledProcessError(1, ['docker', 'load'])):
            with self.assertRaises(CalledProcessError):
                manager.stage(release)
        self.assertEqual(manager.current(), self.old)
        self.assertFalse((self.root / 'pending').exists())

    def test_service_can_traverse_extracted_program_under_private_installer_umask(self):
        tree = self.root / 'payload'
        helper = tree / 'distribution' / manager.MANAGER
        helper.parent.mkdir(parents=True)
        helper.write_text('manager')
        (tree / 'bin').mkdir()
        archive = self.root / 'program.tgz'
        with tarfile.open(archive, 'w:gz') as tar:
            tar.add(tree, arcname='.')
        release = SimpleNamespace(target=self.root / 'releases/v1.0.3',
                                  manifest={'sha256': {manager.MANAGER: manager.digest(helper)}, 'image': 'test'},
                                  asset=lambda name, dest: archive)
        def check_service_access(*args, cwd=None):
            self.assertEqual(cwd.stat().st_mode & 0o005, 0o005)
            self.assertEqual((cwd / 'bin').stat().st_mode & 0o005, 0o005)
        mask = os.umask(0o077)
        try:
            with patch.object(manager, 'run', check_service_access), patch.object(manager, 'docker', return_value=['docker']), \
                    patch.object(manager.subprocess, 'run', return_value=SimpleNamespace(returncode=0)):
                manager.stage(release)
            self.assertEqual(os.umask(0o077), 0o077)
        finally:
            os.umask(mask)

    def test_health_failure_restores_running_release(self):
        with patch.object(manager, 'start', self.start), self.assertRaises(RuntimeError):
            manager.activate(self.new)
        self.assertEqual(manager.current(), self.old)
        self.assertFalse((self.root / 'pending').exists())

    def test_interrupted_switch_recovers_before_next_operation(self):
        (self.root / 'pending').write_text(self.old.name)
        manager.link(self.root / 'current', self.new)
        with patch.object(manager, 'start', self.start):
            manager.recover()
        self.assertEqual(manager.current(), self.old)

    def test_first_start_does_not_reset_an_unloaded_unit(self):
        from subprocess import CompletedProcess
        with patch.object(manager.subprocess, 'run', return_value=CompletedProcess([], 1)), \
                patch.object(manager, 'run') as execute, patch.object(manager, 'healthy', return_value=True):
            manager.start(self.new)
        execute.assert_called_once_with('systemctl', 'restart', manager.SERVICE)

    def test_successful_switch_preserves_rollback_target(self):
        with patch.object(manager, 'start', lambda path: manager.link(self.root / 'current', path)):
            manager.activate(self.new)
        self.assertEqual(manager.current(), self.new)
        self.assertEqual(manager.current('previous'), self.old)

    def test_stable_build_replaces_local_build_of_the_same_commit(self):
        m = dict(schema=1, platform='debian13-amd64', version='1.0.2', commit='a' * 40, image='sha256:' + 'b' * 64,
                 sha256={n: 'a' * 64 for n in (manager.ARCHIVE, manager.IMAGE, manager.MANAGER)})
        (self.new / 'release.json').write_text(json.dumps(m))
        m['sha256'][manager.ARCHIVE] = 'b' * 64
        (self.root / 'release.json').write_text(json.dumps(m))
        stable = manager.Release(self.root)
        self.assertNotEqual(stable.target, self.new)
        self.assertRegex(stable.target.name, manager.SLOT)
        self.assertEqual(manager.Release(self.root).target, stable.target)
        m['commit'] = 'c' * 40
        (self.root / 'release.json').write_text(json.dumps(m))
        with self.assertRaises(ValueError):
            manager.Release(self.root)

    def test_corrupt_archive_and_unsafe_versions_are_rejected(self):
        manifest = dict(schema=1, platform='debian13-amd64', version='1.0.2', commit='a' * 40, image='sha256:' + 'b' * 64,
                        sha256={n: hashlib.sha256(b'expected').hexdigest() for n in (manager.ARCHIVE, manager.IMAGE, manager.MANAGER)})
        path = self.root / 'release.json'
        (self.new / 'release.json').write_text(json.dumps(manifest))
        path.write_text(json.dumps(manifest))
        (self.root / manager.ARCHIVE).write_bytes(b'incorrect')
        with self.assertRaises(ValueError):
            manager.Release(self.root).asset(manager.ARCHIVE, self.root)
        manifest['version'] = '../../oops'
        path.write_text(json.dumps(manifest))
        with self.assertRaises(ValueError):
            manager.Release(self.root)


class ConfigurationUpdateTest(unittest.TestCase):
    def test_schema7_helper_receives_private_runtime_path_for_upgrade_and_rollback(self):
        for active_schema,target_schema in [(7,6),(6,7),(7,0)]:
            with tempfile.TemporaryDirectory() as tmp:
                root=Path(tmp);active=root/'active';target=root/'target'
                for folder,schema in [(active,active_schema),(target,target_schema)]:
                    (folder/'distribution').mkdir(parents=True)
                    (folder/'distribution/configuration-state.py').touch()
                    (folder/'package.json').write_text(json.dumps({'agentOfficeConfigurationSchema':schema}))
                with patch.object(manager,'HOME',root/'home'),patch.object(manager,'current',return_value=active),patch.object(manager,'run') as run:
                    manager.prepare_configuration(target)
                self.assertEqual(run.call_args_list[1].args[-2:],('--runtime',root/'home/codex-runtime'))
                expected=active if active_schema>target_schema else target
                self.assertEqual(run.call_args_list[1].args[6],expected/'distribution/configuration-state.py')

    def test_downgrade_uses_the_newer_active_helper_even_when_target_has_an_older_helper(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);active=root/'active';target=root/'target'
            for folder,schema in [(active,2),(target,1)]:
                (folder/'distribution').mkdir(parents=True)
                (folder/'distribution/configuration-state.py').touch()
                (folder/'package.json').write_text(json.dumps({'agentOfficeConfigurationSchema':schema}))
            with patch.object(manager,'HOME',root/'home'),patch.object(manager,'current',return_value=active),patch.object(manager,'run') as run:
                manager.prepare_configuration(target)
            self.assertEqual(run.call_args_list[1].args[-3:],(active/'distribution/configuration-state.py',root/'home/office/.agent-office','1'))

    def test_shipping_package_schema_matches_the_backend(self):
        root=Path(__file__).resolve().parents[2]
        backend=(root/'src/server/floor-registry.ts').read_text()
        schema=int(re.search(r'export const CONFIGURATION_SCHEMA = (\d+);',backend).group(1))
        self.assertEqual(manager.configuration_schema(root),schema)

    def test_schema_metadata_is_explicit_and_old_releases_are_schema_zero(self):
        with tempfile.TemporaryDirectory() as tmp:
            target=Path(tmp)
            self.assertEqual(manager.configuration_schema(target),0)
            for value in [1,0,2]:
                (target/'package.json').write_text(json.dumps({'agentOfficeConfigurationSchema':value}))
                self.assertEqual(manager.configuration_schema(target),value)
            for value in [True,'1',-1,2147483648]:
                (target/'package.json').write_text(json.dumps({'agentOfficeConfigurationSchema':value}))
                with self.assertRaises(ValueError):manager.configuration_schema(target)

    def test_new_release_prepares_configuration_before_activation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);target=root/'release';(target/'distribution').mkdir(parents=True)
            (target/'distribution/configuration-state.py').touch()
            (target/'package.json').write_text(json.dumps({'agentOfficeConfigurationSchema':1}))
            with patch.object(manager,'HOME',root/'home'),patch.object(manager,'current',return_value=None),patch.object(manager,'run') as run:
                manager.prepare_configuration(target)
            self.assertEqual(run.call_args_list[0].args,('systemctl','stop',manager.SERVICE))
            self.assertEqual(run.call_args_list[1].args,('runuser','-u',manager.USER,'--',manager.sys.executable,'-I',
                target/'distribution/configuration-state.py',root/'home/office/.agent-office','1'))

    def test_rollback_uses_active_release_helper_for_a_json_only_target(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);target=root/'old';target.mkdir();active=root/'new';(active/'distribution').mkdir(parents=True)
            helper=active/'distribution/configuration-state.py';helper.touch()
            with patch.object(manager,'HOME',root/'home'),patch.object(manager,'current',return_value=active),patch.object(manager,'run') as run:
                manager.prepare_configuration(target)
            self.assertEqual(run.call_args_list[1].args[-3:],(helper,root/'home/office/.agent-office','0'))

    def test_unconverted_database_cannot_be_started_with_an_unaware_release(self):
        import sqlite3
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);data=root/'home/office/.agent-office';data.mkdir(parents=True)
            with closing(sqlite3.connect(data/'configuration.sqlite3')) as db:db.execute('PRAGMA user_version=1')
            target=root/'old';target.mkdir()
            with patch.object(manager,'HOME',root/'home'),patch.object(manager,'current',return_value=None):
                with self.assertRaisesRegex(ValueError,'conversione richiesta'):manager.prepare_configuration(target)


class RequestUpdateTest(unittest.TestCase):
    def test_operational_preflight_precedes_stop_and_backup_follows_stop(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); target = root / 'target'; (target / 'distribution').mkdir(parents=True)
            (target / 'package.json').write_text('{}'); (target / 'distribution/request-state.py').touch()
            data = root / 'home/office/.agent-office/requests'; data.mkdir(parents=True); (data / 'operations.sqlite3').touch()
            exists = Path.exists
            def isolated_exists(path):
                return False if str(path) == '/etc/agent-office-palace.env' else exists(path)
            with patch.object(manager, 'HOME', root / 'home'), patch.object(manager, 'current', return_value=None), patch.object(manager, 'run') as run, patch.object(Path, 'exists', isolated_exists):
                manager.prepare_configuration(target)
            calls = [c.args for c in run.call_args_list]
            self.assertEqual(len(calls), 3)
            self.assertEqual(calls[0][-1], '--check-only')
            self.assertEqual(calls[1], ('systemctl', 'stop', manager.SERVICE))
            self.assertEqual(calls[2], calls[0][:-1])

    def test_enabled_adapter_rejects_an_unaware_downgrade_before_stopping(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); target = root / 'target'; target.mkdir()
            (target / 'package.json').write_text('{}'); (target / 'release.json').write_text('{}')
            state = root / 'home/.local/state/agent-office-requests'; state.mkdir(parents=True); (state / 'state.json').write_text('{}')
            with patch.object(manager, 'HOME', root / 'home'), patch.object(manager, 'current', return_value=None), patch.object(manager, 'run') as run:
                with self.assertRaisesRegex(ValueError, 'downgrade'):
                    manager.prepare_configuration(target)
                run.assert_not_called()


if __name__ == '__main__':
    unittest.main()
