import importlib.util
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('configuration_state', Path(__file__).with_name('configuration-state.py'))
state = importlib.util.module_from_spec(spec)
spec.loader.exec_module(state)


class ConfigurationStateTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix='aop-config-rollback-')
        self.addCleanup(self.tmp.cleanup)
        self.data = Path(self.tmp.name)
        self.defs = [dict(id='docs', name='Documenti', dir=str(self.data / 'workspace'), repo='uffici/Uff_docs',
                          forgejoId=101, palette=2, addedBy='Juri', addedAt=123)]
        (self.data / 'floors.json').write_text(json.dumps(self.defs))
        (self.data / 'workers.json').write_text('preserve agent sessions')
        self.node()

    def node(self):
        result = subprocess.check_output(['node', '--import', 'tsx', '--input-type=module', '-e',
            "import {FloorRegistry} from './src/server/floor-registry.ts'; console.log(JSON.stringify(new FloorRegistry(process.argv[1]).read()))",
            str(self.data)], cwd=ROOT, text=True)
        return json.loads(result)

    def sql(self, query, args=()):
        with closing(sqlite3.connect(self.data / 'configuration.sqlite3')) as db:
            with db:
                return db.execute(query, args).fetchall()

    def test_round_trip_preserves_new_changes_and_runtime_files(self):
        self.sql('UPDATE offices SET name=?', ('Documenti modificati dopo aggiornamento',))
        expected = [{**self.defs[0], 'name':'Documenti modificati dopo aggiornamento'}]
        state.prepare(self.data, 0)
        self.assertEqual(json.loads((self.data / 'floors.json').read_text()), expected)
        self.assertEqual(self.sql('PRAGMA user_version'), [(0,)])
        self.assertEqual(self.sql('SELECT * FROM schema_migrations'), [])
        self.assertEqual((self.data / 'workers.json').read_text(), 'preserve agent sessions')
        state.prepare(self.data, 0)  # Repeating an interrupted/retried update is safe.
        self.assertEqual(self.node(), expected)
        self.assertFalse((self.data / 'floors.json').exists())

    def test_a_compatible_release_does_not_export_or_remove_offices(self):
        state.prepare(self.data, 1)
        self.assertEqual(self.sql('PRAGMA user_version'), [(1,)])
        self.assertFalse((self.data / 'floors.json').exists())
        self.assertEqual(self.node(), self.defs)

    def test_future_schema_is_preserved_and_downgrade_is_blocked(self):
        self.sql('PRAGMA user_version=2')
        with self.assertRaisesRegex(ValueError, 'piu recente'):
            state.prepare(self.data, 0)
        self.assertEqual(self.sql('PRAGMA user_version'), [(2,)])
        self.assertFalse((self.data / 'floors.json').exists())

    def test_unexpected_json_is_never_overwritten(self):
        (self.data / 'floors.json').write_text('unrecognized content')
        with self.assertRaisesRegex(ValueError, 'JSON inatteso'):
            state.prepare(self.data, 0)
        self.assertEqual((self.data / 'floors.json').read_text(), 'unrecognized content')
        self.assertEqual(self.sql('PRAGMA user_version'), [(1,)])

    def test_failed_export_keeps_database_and_removes_only_its_temporary_file(self):
        with patch.object(state.os, 'replace', side_effect=OSError('injected write failure')):
            with self.assertRaises(OSError):
                state.prepare(self.data, 0)
        self.assertEqual(self.sql('PRAGMA user_version'), [(1,)])
        self.assertEqual(self.sql('SELECT name FROM offices'), [('Documenti',)])
        self.assertEqual(list(self.data.glob('.offices-rollback-*')), [])
        self.assertFalse((self.data / 'floors.json').exists())
        state.prepare(self.data, 0)
        if os.name != 'nt':
            self.assertEqual((self.data / 'floors.json').stat().st_mode & 0o777, 0o600)

    def test_unknown_target_and_missing_database(self):
        with self.assertRaises(ValueError):
            state.prepare(self.data, -1)
        with tempfile.TemporaryDirectory() as missing:
            state.prepare(Path(missing), 0)
            self.assertEqual(list(Path(missing).iterdir()), [])

    def test_forward_updates_are_not_blocked_but_unknown_down_conversions_are(self):
        state.prepare(self.data, 2)
        self.assertEqual(self.sql('PRAGMA user_version'), [(1,)])
        self.sql('PRAGMA user_version=2')
        state.prepare(self.data, 2)
        with self.assertRaisesRegex(ValueError, 'piu recente'):
            state.prepare(self.data, 1)
        self.assertEqual(self.sql('PRAGMA user_version'), [(2,)])
        self.assertFalse((self.data / 'floors.json').exists())


if __name__ == '__main__':
    unittest.main()
