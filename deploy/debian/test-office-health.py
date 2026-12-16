import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch, call

spec = importlib.util.spec_from_file_location('health', Path(__file__).with_name('office-health.py'))
h = importlib.util.module_from_spec(spec)
spec.loader.exec_module(h)


class BootTests(unittest.TestCase):
    def setUp(self):
        root = patch.object(h.os, 'getuid', return_value=0)
        root.start()
        self.addCleanup(root.stop)

    def test_dependency_chain_and_reverse_shutdown(self):
        units = h.units(1234)
        def after(name):
            return next(line.split('=', 1)[1].split() for line in units[name].splitlines() if line.startswith('After='))
        for name in ['forgejo.service', 'user@1234.service']:
            self.assertIn('agent-office-network.service', after(name+'.d/75-office-order.conf'))
            self.assertIn(name, after('agent-office-infra.service'))
        self.assertIn('agent-office-infra.service', after('nginx.service.d/75-office-order.conf'))
        self.assertIn('nginx.service', after('agent-office-proxy-ready.service'))
        self.assertIn('agent-office-proxy-ready.service', after(h.SERVICE+'.d/75-office-order.conf'))
        self.assertIn(h.SERVICE, after('agent-office-containers.service'))
        self.assertIn('ExecStop=', units['agent-office-containers.service'])
        self.assertIn('agent-office-containers.service', after('agent-office-health.service'))

    def test_retries_and_initial_delay(self):
        with patch.object(h, 'report', side_effect=[False, False, True]), patch.object(h.time, 'sleep') as sleep:
            self.assertTrue(h.wait(h.ALL))
            self.assertEqual(sleep.call_args_list, [call(20), call(5), call(5)])

    def test_unavailable_never_green(self):
        with patch.object(h, 'report', return_value=False), patch.object(h.time, 'sleep'), \
                patch.object(h.time, 'monotonic', side_effect=[0, 115]):
            self.assertFalse(h.wait(h.ALL))

    def test_warm_update_does_not_delay_or_block_plugins(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(h, 'BOOT', Path(tmp)), \
                patch.object(h, 'BLOCK', Path(tmp)/'wait'), patch.object(h, 'wait', return_value=True) as wait:
            (h.BOOT/'warm').touch()
            self.assertTrue(h.main('network', []))
            wait.assert_called_once_with(h.GROUPS['network'], False)
            self.assertFalse(h.BLOCK.exists())

    def test_failed_backend_never_starts_adapter(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(h, 'BOOT', Path(tmp)), \
                patch.object(h, 'BLOCK', Path(tmp)/'wait'), patch.object(h, 'wait', return_value=False), \
                patch.object(h, 'worker') as worker:
            self.assertFalse(h.main('boot', []))
            worker.assert_not_called()

    def test_cold_barrier_released_after_office_ready(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(h, 'BOOT', Path(tmp)), \
                patch.object(h, 'BLOCK', Path(tmp)/'wait'), patch.object(h, 'wait', return_value=True) as wait, \
                patch.object(h, 'worker') as worker:
            self.assertTrue(h.main('network', []))
            self.assertTrue(h.BLOCK.exists())
            self.assertTrue(h.main('boot', []))
            self.assertFalse(h.BLOCK.exists())
            worker.assert_called_once_with('start')
            self.assertEqual(wait.call_args_list, [call(h.GROUPS['network'], True), call(h.GROUPS['office']), call(h.ALL)])

    def test_mcp_is_opt_in(self):
        with patch.object(h, 'config', return_value=None), tempfile.TemporaryDirectory() as tmp, \
                patch.object(h, 'ADAPTER', Path(tmp)/'missing'):
            self.assertEqual(h.probe('MCP Adapter'), 'OFF')
            self.assertEqual(h.probe('MCP Backend'), 'OFF')
            self.assertEqual(h.probe('Forgejo Ownership'), 'N/A')
            with patch.object(h, 'config', return_value={'mode':'controlled'}):
                self.assertEqual(h.check(['MCP Adapter']), {'MCP Adapter':'FAIL'})

    def test_foreign_container_never_stopped(self):
        with patch.object(h, 'docker', return_value='[{"Name":"/other","Config":{"Labels":{}}}]') as docker:
            with self.assertRaises((ValueError, KeyError)):
                h.change_container(False, False)
            self.assertEqual(docker.call_count, 1)
            self.assertEqual(docker.call_args.args[0], 'inspect')

    def test_owned_containers_stopped_by_verified_id(self):
        with patch.object(h,'owned',return_value={'Id':'owned','State':{'Running':True}}), patch.object(h,'docker') as docker:
            h.change_container(False, False)
            docker.assert_called_once_with('stop','--time=12','owned',timeout=20)

    def test_install_idempotent_and_preserves_foreign_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp)/'unit'
            h.put(p, h.HEADER+'one')
            h.put(p, h.HEADER+'two')
            self.assertEqual(p.read_text(), h.HEADER+'two')
            p.write_text('custom')
            with self.assertRaises(ValueError):
                h.put(p, h.HEADER+'three')
            self.assertEqual(p.read_text(), 'custom')

    def test_worker_failure_is_red(self):
        with patch.object(h, 'worker', side_effect=TimeoutError):
            self.assertFalse(h.report(['MCP Backend']))


if __name__ == '__main__':
    unittest.main()
