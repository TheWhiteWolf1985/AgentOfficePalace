"""Exercise bridge replies without root, Docker, mount or real worker data."""
import errno
import io
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


HERE = Path(__file__).parent
CHILD = '''
from pathlib import Path
import importlib.util,json,os,sys
from types import SimpleNamespace
spec=importlib.util.spec_from_file_location('git_scratch_fixture',sys.argv[1])
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
module.pwd.getpwnam=lambda name:SimpleNamespace(pw_uid=os.getuid(),pw_gid=os.getgid())
def operation(*args):
    Path(sys.argv[2]).write_text(json.dumps(list(args)))
    if sys.argv[3]=='fail':raise OSError('synthetic operation failure')
module.scratch=operation
module.serve()
'''


@unittest.skipIf(os.name != 'posix', 'Git bridge runs on Linux/POSIX')
class GitScratchReplyTest(unittest.TestCase):
    def invoke(self, *, disconnected=False, failed=False, unbuffered=False):
        with tempfile.TemporaryDirectory() as temp:
            record = Path(temp) / 'operation.json'
            args = [sys.executable, '-B', '-c', CHILD, str(HERE / 'git-scratch.py'), str(record),
                    'fail' if failed else 'success']
            env = dict(os.environ)
            env.pop('PYTHONUNBUFFERED', None)
            if unbuffered:
                env['PYTHONUNBUFFERED'] = '1'
            if disconnected:
                reader, writer = os.pipe()
                os.close(reader)
                try:
                    result = subprocess.run(args, input=b'prepare 123456789abc\n', stdout=writer,
                                            stderr=subprocess.PIPE, timeout=10, env=env)
                finally:
                    os.close(writer)
            else:
                result = subprocess.run(args, input=b'prepare 123456789abc\n', stdout=subprocess.PIPE,
                                        stderr=subprocess.PIPE, timeout=10, env=env)
            self.assertEqual(json.loads(record.read_text()),
                             ['prepare', '123456789abc', os.getuid(), os.getgid()])
            self.assertEqual(result.returncode, 0, result.stderr.decode())
            self.assertNotIn(b'Traceback', result.stderr)
            self.assertNotIn(b'BrokenPipe', result.stderr)
            return result

    def test_normal_client_gets_success(self):
        result = self.invoke()
        self.assertEqual(json.loads(result.stdout), {'ok': True})
        self.assertEqual(result.stderr, b'')

    def test_closed_pipe_keeps_completed_operation_and_clean_exit(self):
        self.assertEqual(self.invoke(disconnected=True).stderr, b'')

    def test_closed_unbuffered_pipe_also_exits_cleanly(self):
        self.assertEqual(self.invoke(disconnected=True, unbuffered=True).stderr, b'')

    def test_operation_failure_still_returns_error_and_logs_cause(self):
        result = self.invoke(failed=True)
        self.assertIn('error', json.loads(result.stdout))
        self.assertIn(b'synthetic operation failure', result.stderr)

    def test_closed_pipe_does_not_hide_operation_failure(self):
        result = self.invoke(disconnected=True, failed=True)
        self.assertIn(b'synthetic operation failure', result.stderr)

    def test_unrelated_response_error_is_not_swallowed(self):
        bridge = runpy.run_path(str(HERE / 'git-scratch.py'))
        serve = bridge['serve']
        class BadOutput:
            def write(self, text):
                return len(text)
            def flush(self):
                raise OSError(errno.ENOSPC, 'synthetic response failure')
        with patch.object(serve.__globals__['pwd'], 'getpwnam', return_value=SimpleNamespace(pw_uid=1, pw_gid=2)), \
                patch.dict(serve.__globals__, scratch=lambda *args: None), \
                patch('sys.stdin', io.TextIOWrapper(io.BytesIO(b'prepare 123456789abc\n'))), \
                patch('sys.stdout', BadOutput()):
            with self.assertRaises(OSError) as caught:
                serve()
            self.assertEqual(caught.exception.errno, errno.ENOSPC)


if __name__ == '__main__':
    unittest.main()
