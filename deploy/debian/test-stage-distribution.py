import importlib.util
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('helpers', Path(__file__).with_name('stage-distribution.py'))
helpers = importlib.util.module_from_spec(spec)
spec.loader.exec_module(helpers)


class StagingTest(unittest.TestCase):
    def fixture(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name).resolve()
        source, package = root / 'source', root / 'package'
        (package / 'distribution/publisher').mkdir(parents=True)
        for name, origin in helpers.FILES.items():
            target = source / origin
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(b'#!/usr/bin/python3\r\nvalue = 1\r\n' if name.endswith('.py') else b'export const value = 1;\r\n')
        return source, package

    def test_complete_portable_helpers_and_modes(self):
        source, package = self.fixture()
        result = helpers.stage(package, source)
        self.assertIn('office-mcp-access.py', result)
        self.assertEqual(len(result), len(helpers.FILES))
        for name in result:
            path = package / 'distribution' / name
            self.assertNotIn(b'\r', path.read_bytes())
            if name in helpers.EXECUTABLE:
                self.assertEqual(path.read_bytes().splitlines()[0], b'#!/usr/bin/python3')

    def test_missing_administrative_helper_fails(self):
        source, package = self.fixture()
        (source / helpers.FILES['office-mcp-access.py']).unlink()
        with self.assertRaisesRegex(ValueError, 'Missing first-party'):
            helpers.stage(package, source)

    def test_redirected_destination_fails(self):
        if __import__('os').name == 'nt':
            self.skipTest('Symlink permission depends on Windows policy')
        source, package = self.fixture()
        target = package / 'distribution/agent-office-release.py'
        target.symlink_to(source / 'unrelated')
        with self.assertRaisesRegex(ValueError, 'Redirected'):
            helpers.stage(package, source)

    def test_invalid_shebang_fails_before_executable_write(self):
        source, package = self.fixture()
        (source / helpers.FILES['agent-office-release.py']).write_bytes(b'#!/usr/bin/python3\rvalue=1')
        with self.assertRaisesRegex(ValueError, 'encoding'):
            helpers.stage(package, source)

    def test_application_changes_are_only_line_endings_and_keep_modes(self):
        source, package = self.fixture()
        before = {}
        for name in ['bin/agent-office.js', 'bin/office-queue.js',
                     'bin/office-request-renew.mjs']:
            path = package / name
            path.parent.mkdir(exist_ok=True)
            raw = b'#!/usr/bin/env node\r\nconsole.log("untouched");\r\n'
            path.write_bytes(raw)
            path.chmod(helpers.LAUNCHER_MODES[name])
            before[name] = (raw, path.stat().st_mode)
        changes = helpers.normalize_launchers(package)
        self.assertEqual(set(changes), set(before))
        for name, (raw, mode) in before.items():
            self.assertEqual((package / name).read_bytes(), raw.replace(b'\r\n', b'\n'))
            self.assertEqual((package / name).stat().st_mode, mode)
        self.assertEqual(helpers.normalize_launchers(package), {})

    def test_unreviewed_vendor_crlf_is_not_silently_modified(self):
        source, package = self.fixture()
        vendor = package / 'node_modules/vendor/tool.sh'
        vendor.parent.mkdir(parents=True)
        raw = b'#!/bin/sh\r\nexit 0\r\n'
        vendor.write_bytes(raw)
        with self.assertRaisesRegex(ValueError, 'Third-party'):
            helpers.normalize_launchers(package)
        self.assertEqual(vendor.read_bytes(), raw)


if __name__ == '__main__':
    unittest.main()
