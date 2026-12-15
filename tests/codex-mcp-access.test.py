import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest

ROOT = Path(os.environ.get('AOP_TEST_SOURCE_ROOT', Path(__file__).resolve().parents[1]))
spec = importlib.util.spec_from_file_location('access', ROOT / 'deploy/debian/office-mcp-access.py')
access = importlib.util.module_from_spec(spec); spec.loader.exec_module(access)


class Grants(unittest.TestCase):
    def test_explicit_no_expiry_preserves_scope_hash_and_revocation(self):
        with tempfile.TemporaryDirectory() as directory:
            root=Path(directory);grants=root/'grants.json';config=root/'config.json'
            grants.write_text('[]');grants.chmod(0o600)
            config.write_text(json.dumps({'version':1,'mode':'controlled','instance':'test','offices':[{'id':'office'}],'grantsFile':str(grants)}));config.chmod(0o600)
            result=access.apply(config,'grant','client',['office'],True,root/'access.json',now=100,no_expiry=True)
            secret=json.loads((root/'access.json').read_text());row=json.loads(grants.read_text())[0]
            self.assertIsNone(result['expires']);self.assertIsNone(secret['expires']);self.assertIsNone(row['expires'])
            self.assertEqual(row['actions'],['discover','read','submit','clarify']);self.assertEqual(row['offices'],['office'])
            self.assertEqual(row['hash'],hashlib.sha256(secret['token'].encode()).hexdigest())
            self.assertNotIn(secret['token'],json.dumps(result));self.assertNotIn(secret['token'],json.dumps(access.apply(config,'list')))
            access.apply(config,'revoke',grant_id=result['id']);self.assertTrue(json.loads(grants.read_text())[0]['revoked'])

    def test_explicit_production_lifetime_and_in_place_migration(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); grants = root / 'grants.json'; config = root / 'config.json'
            grants.write_text('[]'); grants.chmod(0o600)
            settings = {'version': 1, 'mode': 'controlled', 'instance': 'test', 'offices': [{'id': 'office'}],
                        'grantsFile': str(grants)}
            config.write_text(json.dumps(settings)); config.chmod(0o600)
            issued = access.apply(config, 'grant', 'one-pc', ['office'], True, root / 'temporary.json')
            with self.assertRaises(ValueError):
                access.apply(config, 'grant', 'pc', ['office'], False, root / 'permanent.json', permanent=True)
            with self.assertRaises(ValueError):
                access.apply(config, 'make-permanent', grant_id=issued['id'])
            settings['permanentMachineGrants'] = True
            config.write_text(json.dumps(settings))
            before, = json.loads(grants.read_text())
            access.apply(config, 'make-permanent', grant_id=issued['id'])
            after, = json.loads(grants.read_text())
            self.assertEqual(after, {**before, 'lifetime': 'permanent', 'expires': None})
            access.apply(config, 'grant', 'another-pc', ['office'], False, root / 'permanent.json', permanent=True)
            exported = json.loads((root / 'permanent.json').read_text())
            self.assertEqual(exported['lifetime'], 'permanent'); self.assertIsNone(exported['expires'])
            access.apply(config, 'revoke', grant_id=issued['id'])
            with self.assertRaises(ValueError):
                access.apply(config, 'make-permanent', grant_id=issued['id'])

    def test_create_scope_hash_and_revoke_without_returning_secrets(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); grants = root / 'grants.json'; config = root / 'config.json'
            grants.write_text('[]'); grants.chmod(0o600)
            config.write_text(json.dumps({'version':1,'mode':'controlled','instance':'test-instance','offices':[{'id':'office'}],'grantsFile':str(grants)}));config.chmod(0o600)
            result = access.apply(config,'grant','client',['office'],True,root/'secret.json',now=100)
            secret = json.loads((root/'secret.json').read_text()); rows = json.loads(grants.read_text())
            self.assertNotIn(secret['token'],json.dumps(result));self.assertEqual(rows[0]['hash'],hashlib.sha256(secret['token'].encode()).hexdigest())
            self.assertEqual(rows[0]['offices'],['office']);self.assertEqual(rows[0]['expires'],86500000)
            self.assertEqual((root/'secret.json').stat().st_mode & 0o777,0o600)
            listed = access.apply(config,'list');self.assertNotIn('hash',listed[0]);self.assertNotIn(secret['token'],json.dumps(listed))
            access.apply(config,'revoke',grant_id=result['id']);self.assertTrue(json.loads(grants.read_text())[0]['revoked'])

    def test_bad_scope_existing_output_and_read_only_write_fail_without_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory); grants=root/'grants.json';config=root/'config.json';grants.write_text('[]');grants.chmod(0o600)
            config.write_text(json.dumps({'version':1,'mode':'read-only','instance':'test','offices':[{'id':'office'}],'grantsFile':str(grants)}));config.chmod(0o600)
            for offices,write in [(['another'],False),(['office'],True),([],False)]:
                with self.assertRaises(ValueError):access.apply(config,'grant','client',offices,write,root/'secret.json')
                self.assertEqual(grants.read_text(),'[]');self.assertFalse((root/'secret.json').exists())
            (root/'secret.json').write_text('keep')
            with self.assertRaises(ValueError):access.apply(config,'grant','client',['office'],False,root/'secret.json')
            self.assertEqual((root/'secret.json').read_text(),'keep')


if __name__ == '__main__':unittest.main()
