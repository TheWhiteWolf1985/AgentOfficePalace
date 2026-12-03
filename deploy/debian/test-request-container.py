"""Opt-in real rootless Docker integration. Uses only named synthetic test resources."""
import json
import hashlib
import os
from pathlib import Path
import runpy
import signal
import subprocess
import sys
import time
import unittest

HERE = Path(__file__).parent
launcher = runpy.run_path(str(HERE / 'request-adapter.py'))


@unittest.skipUnless(os.name == 'posix' and os.environ.get('AOP_REQUEST_TEST_ROOT'), 'Explicit isolated Linux Docker fixture required')
class ContainerAcceptance(unittest.TestCase):
    def test_clean_install_upgrade_failure_crash_and_rollback_preserve_private_state(self):
        root = Path(os.environ['AOP_REQUEST_TEST_ROOT'])
        self.assertIn('request-stack', str(root))
        self.assertEqual(root.resolve(), root)
        self.assertNotEqual(os.getuid(), 0)
        images = [os.environ['AOP_REQUEST_TEST_' + key + '_IMAGE'] for key in ['OLD', 'NEW', 'BAD']]
        name, port = 'aop-request-adapter-qa-20261203', 53213
        state = root / os.environ.get('AOP_REQUEST_TEST_STATE_NAME', 'adapter-state')
        initial = dict(name=name, port=port, socket_dir=str(root / 'request-gateway'), image=images[0])
        original = {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in [root / 'requester.json', root / 'grants.json', root / 'configuration.json']}
        def verify():
            inspected = launcher['inspect'](name)
            self.assertEqual(inspected['Config']['User'], '1000:1000')
            self.assertTrue(inspected['HostConfig']['ReadonlyRootfs'])
            self.assertEqual(inspected['HostConfig']['CapDrop'], ['ALL'])
            self.assertEqual(len(inspected['Mounts']), 1)
            self.assertEqual(inspected['Mounts'][0]['Destination'], '/run/backend')
            self.assertFalse(inspected['Mounts'][0]['RW'])
            self.assertTrue(all('TOKEN=' not in e and 'PASSWORD=' not in e for e in inspected['Config']['Env']))
            for f, data in original.items():
                self.assertEqual(hashlib.sha256((root / f).read_bytes()).hexdigest(), data)
            self.assertFalse((root / 'requests/operations.sqlite3').exists())
            result = subprocess.run(['node', str(HERE.parent.parent / 'tests/support/request-container-client.mjs')], capture_output=True, text=True, timeout=30)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(json.loads(result.stdout)['verified'])
        try:
            self.assertIsNone(launcher['inspect'](name))
            launcher['switch'](state, initial=initial)
            verify()
            launcher['switch'](state, images[1])
            verify()
            with self.assertRaises((RuntimeError, subprocess.CalledProcessError)):
                launcher['switch'](state, images[2])
            self.assertEqual(json.loads((state / 'state.json').read_text())['image'], images[1])
            verify()
            launcher['switch'](state, images[0])
            verify()
            barrier = root / 'crash-barrier'
            barrier.unlink(missing_ok=True)
            script = """import runpy,subprocess,signal
from pathlib import Path
m=runpy.run_path(%r);original=subprocess.run
def run(args,*a,**kw):
 r=original(args,*a,**kw)
 if args[:2]==['docker','rename']:
  Path(%r).write_text('renamed');signal.pause()
 return r
subprocess.run=run
m['switch'](Path(%r),%r)
""" % (str(HERE / 'request-adapter.py'), str(barrier), str(state), images[1])
            child = subprocess.Popen([sys.executable, '-B', '-c', script], stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
            try:
                for _ in range(450):
                    if barrier.exists():
                        break
                    if child.poll() is not None:
                        self.fail('Crash fixture exited before barrier')
                    time.sleep(.1)
                self.assertTrue(barrier.exists())
                self.assertTrue((state / 'pending.json').exists())
                child.kill();child.wait(timeout=10)
            finally:
                if child.poll() is None:
                    child.kill();child.wait(timeout=10)
                child.stderr.close()
            launcher['switch'](state, images[0])
            self.assertFalse((state / 'pending.json').exists())
            verify()
        finally:
            for target in [name, name + '-previous']:
                if launcher['inspect'](target):
                    subprocess.run(['docker', 'rm', '-f', target], check=True, stdout=subprocess.DEVNULL)


if __name__ == '__main__':
    unittest.main()
