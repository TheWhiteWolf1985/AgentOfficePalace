"""Isolated installer/update checks. The Unix socket test runs on Linux as root."""
from contextlib import ExitStack
import importlib.util
import os
from pathlib import Path
import pwd
import tempfile
import threading
import unittest
from unittest.mock import patch
from types import SimpleNamespace


def load(file):
    spec = importlib.util.spec_from_file_location(file.stem, file)
    obj = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(obj)
    return obj


here = Path(__file__).resolve().parent
h = load(here/'office-health.py')
gui = load(here/'office-updates.py')
auditdir = here.parent/'forgejo-audit'
server = load(auditdir/'server.py')
p = load(auditdir/'provision.py')
binding = dict(repositoryId=17, repository='offices/docs', server='https://office.invalid/')


class Deployment(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.root = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        stack.enter_context(patch.object(h, 'UNIT', self.root))
        stack.enter_context(patch.object(h, 'AUDIT_ETC', self.root/'private'))
        self.call = stack.enter_context(patch.object(h, 'cmd', return_value='not-found'))
        self.unit = self.root/h.AUDIT_UNIT
        self.drop = self.root/(h.SERVICE+'.d/55-audit.conf')

    def test_install_upgrade_and_rollback_preserve_credentials(self):
        user = SimpleNamespace(pw_dir='/nonexistent', pw_shell='/usr/sbin/nologin', pw_uid=980)
        with patch.object(h.pwd, 'getpwnam', side_effect=[KeyError(),user,user]):
            h.install_audit()
            first = self.unit.read_bytes()
            h.AUDIT_ETC.mkdir()
            config = h.AUDIT_ETC/'config.json'
            config.write_text('existing')
            h.install_audit()
            self.assertEqual(self.unit.read_bytes(), first)
            self.assertEqual(config.read_text(), 'existing')
        self.assertEqual(sum(c.args[0]=='useradd' for c in self.call.call_args_list), 1)
        self.assertIn('ConditionPathExists=', self.unit.read_text())
        self.assertIn('PartOf='+h.SERVICE, self.unit.read_text())
        self.assertIn('Before='+h.SERVICE, self.unit.read_text())
        self.assertIn('After='+h.AUDIT_UNIT, self.drop.read_text())
        self.assertIn('current/distribution/forgejo-audit/server.py', self.unit.read_text())
        self.assertNotIn('secret', self.unit.read_text())

    def test_custom_audit_and_order_are_preserved(self):
        self.unit.write_bytes(b'local unit')
        self.drop.parent.mkdir()
        self.drop.write_bytes(b'local dependencies')
        h.install_audit()
        self.call.assert_not_called()
        self.assertEqual(self.unit.read_bytes(), b'local unit')
        self.assertEqual(self.drop.read_bytes(), b'local dependencies')

    def test_existing_unmanaged_account_is_not_reused(self):
        with patch.object(h.pwd, 'getpwnam', return_value=object()):
            h.install_audit()
        self.assertFalse(self.unit.exists())

    def test_disabled_and_read_only_have_no_upstream_effects(self):
        with patch.object(h, 'get') as get:
            for cfg in [None, dict(mode='read-only')]:
                self.assertEqual(h.audit(cfg, preflight=True), 'OFF')
            get.assert_not_called()

    def test_legacy_multi_repository_denied_before_switch(self):
        token = self.root/'test'
        token.write_text('fixture')
        cfg = dict(mode='controlled', offices=[binding], server='https://192.0.2.1:8443/',
                   caFile='unused', auditTokenFile=str(token))
        with patch.object(h,'local_ip',return_value='192.0.2.1'), patch.object(h.ssl,'create_default_context'), \
                patch.object(h.http.client,'HTTPSConnection'), patch.object(h,'get') as get:
            get.return_value=b'[{"id":17}]'
            self.assertEqual(h.audit(cfg, preflight=True),'N/A')
            for invalid in [b'[]', b'[{"id":18}]', b'[{"id":17},{"id":18}]']:
                get.return_value=invalid
                with self.assertRaises(ValueError):
                    h.audit(cfg,preflight=True)

    def test_gui_and_manual_preflight_fail_before_activation(self):
        r = gui.release
        target = self.root/'target'
        (target/'distribution/forgejo-audit').mkdir(parents=True)
        (target/'distribution/forgejo-audit/provision.py').touch()
        (target/'dist/server/server/requests').mkdir(parents=True)
        (target/'dist/server/server/requests/preflight.js').touch()
        def execute(*args, **kwargs):
            if 'audit-preflight' in args:
                raise ValueError('denied')
        with patch.object(r,'requests_config',return_value=self.root/'cfg'), patch.object(r,'run',side_effect=execute) as run, \
                patch.object(gui,'__file__',str(target/'distribution/office-updates.py')), \
                patch.object(r,'current',return_value=self.root/'old'), patch.object(r,'ROOT',self.root):
            for op in [gui.install, lambda:r.activate(target)]:
                run.reset_mock()
                with self.assertRaisesRegex(ValueError,'denied'):
                    op()
                self.assertEqual(len(run.call_args_list),2)
                self.assertEqual(run.call_args.args[:3],('runuser','-u','agentoffice'))
                self.assertFalse((self.root/'pending').exists())

    @unittest.skipUnless(os.getuid()==0,'requires Linux root-owned parent')
    def test_real_broker_isolated_uid_and_route_allowlist(self):
        # /run avoids the world-writable ancestors of /tmp.
        with tempfile.TemporaryDirectory(dir='/run') as work:
            folder = Path(work)
            folder.chmod(0o755)
            identity = pwd.getpwnam('nobody')
            directory = folder/'runtime'
            directory.mkdir()
            os.chown(directory,identity.pw_uid,identity.pw_gid)
            directory.chmod(0o750)
            sock = directory/'fixture.sock'
            live = dict(binding, version=1, ownersTeamId=1, tokenFile='/unused', caFile='/unused')
            def fake(path):
                return dict(id=17, private=True, full_name=binding['repository'], owner={'login':'offices'})
            endpoint = server.Server(sock,server.RepositoryAudit(live, fake))
            self.addCleanup(endpoint.server_close)
            os.chown(sock,identity.pw_uid,identity.pw_gid)
            thread = threading.Thread(target=endpoint.serve_forever,daemon=True)
            thread.start()
            try:
                cfg = dict(mode='controlled',offices=[binding],auditSocket=dict(path=str(sock),uid=identity.pw_uid))
                self.assertEqual(h.audit(cfg), 'PASS')
                for k,v in [('repositoryId',18),('repository','offices/mail'),('server','https://other.invalid/')]:
                    with self.assertRaises(ValueError):
                        h.audit(dict(cfg, offices=[dict(binding,**{k:v})]))
                sock.chmod(0o666)
                with self.assertRaises(ValueError):
                    h.audit(cfg)
                sock.chmod(0o660)
                with self.assertRaises(ValueError):
                    h.audit(dict(cfg,auditTokenFile='unused'))
                with self.assertRaises(ValueError):
                    h.audit(dict(cfg,auditSocket=dict(path=str(sock),uid=1)))
            finally:
                endpoint.shutdown()
                thread.join()

    @unittest.skipUnless(os.getuid()==0,'requires root file ownership')
    def test_first_provision_custody_and_collision(self):
        user = pwd.getpwnam('nobody')
        token = self.root/'input'
        token.write_text('synthetic')
        token.chmod(0o600)
        cfg = dict(binding, version=1, ownersTeamId=9, tokenFile=str(token), caFile=str(token))
        with patch.object(p,'ROOT',self.root/'broker'),patch.object(p,'SOCKET',self.root/'fake'):
            owner = SimpleNamespace(pw_uid=user.pw_uid,pw_gid=user.pw_gid,pw_dir='/nonexistent',pw_shell='/usr/sbin/nologin')
            p.provision(cfg,owner)
            for name in ['config.json','ca.pem','token']:
                path = p.ROOT/name
                self.assertEqual(path.stat().st_uid,user.pw_uid)
                self.assertEqual(path.stat().st_mode & 0o777,0o400)
            with self.assertRaises(ValueError):
                p.provision(cfg,owner)
            self.assertEqual((p.ROOT/'token').read_text(),'synthetic')


if __name__ == '__main__':
    unittest.main()
