import importlib.util
import io
from pathlib import Path
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('archive_check', Path(__file__).with_name('check-launchers.py'))
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


class ArchiveTest(unittest.TestCase):
    def archive(self, changed=None, extra=None):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / 'actual.tgz'
        files = {name: (b'#!/usr/bin/env node\nconsole.log(1);\n', mode)
                 for name, mode in checker.MODES.items()}
        files.update(changed or {})
        files.update(extra or {})
        with tarfile.open(path, 'w:gz') as tar:
            for name, (raw, mode) in files.items():
                member = tarfile.TarInfo(name)
                member.mode, member.size = mode, len(raw)
                tar.addfile(member, io.BytesIO(raw))
        return path

    def test_full_archive_shebangs_shell_helpers_and_intentional_node_mode(self):
        report = checker.check(self.archive(extra={
            'node_modules/vendor/install.sh': (b'#!/bin/sh\nexit 0\n', 0o755),
            'dist/server/main.js': (b'export const unchanged=1;\r\n', 0o644)}))
        self.assertTrue(report['passed'])
        self.assertEqual(report['regularFilesInspected'], len(checker.MODES) + 2)

    def test_crlf_in_each_reported_launcher_is_rejected(self):
        for name in ['bin/agent-office.js', 'bin/office-queue.js', 'bin/office-request-renew.mjs']:
            with self.subTest(name=name), self.assertRaisesRegex(ValueError, 'Nonportable'):
                checker.check(self.archive({name: (b'#!/usr/bin/env node\r\nexit;\r\n', checker.MODES[name])}))

    def test_missing_executable_bit_is_rejected(self):
        for name, mode in checker.MODES.items():
            if mode == 0o755:
                with self.subTest(name=name), self.assertRaisesRegex(ValueError, 'mode'):
                    checker.check(self.archive({name: (b'#!/usr/bin/env node\n', 0o644)}))

    def test_crlf_shell_helper_anywhere_in_archive_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'Nonportable'):
            checker.check(self.archive(extra={'node_modules/vendor/setup.sh': (b'#!/bin/sh\r\n', 0o755)}))

    def test_shell_helper_without_shebang_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'missing shebang'):
            checker.check(self.archive(extra={'distribution/setup.sh': (b'exit 0\n', 0o755)}))

    def test_embedded_crlf_after_clean_shebang_is_rejected(self):
        with self.assertRaisesRegex(ValueError, 'Nonportable'):
            checker.check(self.archive({'bin/agent-office.js': (b'#!/usr/bin/env node\nexit;\r\n', 0o755)}))


if __name__ == '__main__':
    unittest.main()
