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
        (self.data / 'workspace/.agent-office').mkdir(parents=True)
        (self.data / 'floors.json').write_text(json.dumps(self.defs))
        (self.data / 'workers.json').write_text('preserve agent sessions')
        self.node()
        state.prepare(self.data,2)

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
        state.prepare(self.data, 2)
        self.assertEqual(self.sql('PRAGMA user_version'), [(2,)])
        self.assertFalse((self.data / 'floors.json').exists())
        self.assertEqual(self.node(), self.defs)

    def test_future_schema_is_preserved_and_downgrade_is_blocked(self):
        self.sql('PRAGMA user_version=8')
        with self.assertRaisesRegex(ValueError, 'piu recente'):
            state.prepare(self.data, 0)
        self.assertEqual(self.sql('PRAGMA user_version'), [(8,)])
        self.assertFalse((self.data / 'floors.json').exists())

    def test_unexpected_json_is_never_overwritten(self):
        (self.data / 'floors.json').write_text('unrecognized content')
        with self.assertRaisesRegex(ValueError, 'JSON inatteso'):
            state.prepare(self.data, 0)
        self.assertEqual((self.data / 'floors.json').read_text(), 'unrecognized content')
        self.assertEqual(self.sql('PRAGMA user_version'), [(2,)])

    def test_failed_export_keeps_database_and_removes_only_its_temporary_file(self):
        with patch.object(state.os, 'replace', side_effect=OSError('injected write failure')):
            with self.assertRaises(OSError):
                state.prepare(self.data, 0)
        self.assertEqual(self.sql('PRAGMA user_version'), [(2,)])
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
        self.assertEqual(self.sql('PRAGMA user_version'), [(2,)])
        self.sql('PRAGMA user_version=8')
        state.prepare(self.data, 8)
        with self.assertRaisesRegex(ValueError, 'piu recente'):
            state.prepare(self.data, 1)
        self.assertEqual(self.sql('PRAGMA user_version'), [(8,)])
        self.assertFalse((self.data / 'floors.json').exists())

    def plan(self):
        result = subprocess.check_output(['node', '--import', 'tsx', '--input-type=module', '-e',
            "import {OfficePlanRegistry} from './src/server/floor-registry.ts';const r=new OfficePlanRegistry(process.argv[1],'docs');console.log(JSON.stringify(r.read()))", str(self.data)], cwd=ROOT, text=True)
        return json.loads(result)

    def test_schema2_to_schema1_and_back_preserves_latest_plans(self):
        self.sql("UPDATE offices SET wing=1,plan_revision=plan_revision+1")
        self.sql("UPDATE office_desks SET built=1 WHERE desk_id IN ('desk-17','desk-18')")
        self.sql("UPDATE office_desks SET label_text='Latest',label_color='#2b2d42',label_by='Juri',label_at=987 WHERE desk_id='desk-3'")
        expected=self.plan()
        state.prepare(self.data,1)
        self.assertEqual(self.sql('PRAGMA user_version'),[(1,)])
        file=self.data/'workspace/.agent-office/floorplan.json'
        self.assertEqual(json.loads(file.read_text()),expected)
        self.assertFalse((self.data/'floors.json').exists())
        self.assertEqual(self.plan(),expected)
        self.assertFalse(file.exists())

    def test_schema2_to_zero_also_preserves_plans(self):
        self.sql("UPDATE office_desks SET label_text='To zero',label_color='#2b2d42',label_by='Juri',label_at=1 WHERE desk_id='desk-1'")
        expected=self.plan()
        state.prepare(self.data,0)
        self.assertEqual(self.sql('PRAGMA user_version'),[(0,)])
        self.assertEqual(json.loads((self.data/'workspace/.agent-office/floorplan.json').read_text()),expected)
        self.assertEqual(self.node(),self.defs)
        self.assertEqual(self.plan(),expected)

    def test_unrecognized_plan_and_missing_workspace_block_downgrade_without_loss(self):
        file=self.data/'workspace/.agent-office/floorplan.json'
        file.write_text('{unexpected')
        with self.assertRaisesRegex(ValueError,'Planimetria JSON inattesa'):
            state.prepare(self.data,1)
        self.assertEqual(self.sql('PRAGMA user_version'),[(2,)])
        self.assertEqual(file.read_text(),'{unexpected')

    def test_missing_workspace_is_not_recreated_by_a_downgrade(self):
        workspace=self.data/'workspace'
        workspace.rename(self.data/'unavailable-workspace')
        with self.assertRaisesRegex(ValueError,'Workspace non disponibile'):
            state.prepare(self.data,1)
        self.assertFalse(workspace.exists())
        self.assertEqual(self.sql('PRAGMA user_version'),[(2,)])

    def test_failed_plan_export_leaves_no_temporary_file_or_schema_changes(self):
        with patch.object(state.os,'replace',side_effect=OSError('injected plan failure')):
            with self.assertRaises(OSError):state.prepare(self.data,1)
        self.assertEqual(self.sql('PRAGMA user_version'),[(2,)])
        self.assertEqual(list(self.data.rglob('.offices-rollback-*')),[])
        self.assertFalse((self.data/'workspace/.agent-office/floorplan.json').exists())


class AgentConfigurationStateTest(ConfigurationStateTest):
    # Keep the schema1/2 test matrix above independent; these cases exercise only schema3.
    def setUp(self):
        super().setUp()
        self.worker=dict(id='aabbccddeeff',deskId='desk-1',name='Pixel',kind='agent',provider='codex',runtime='docker',
                         model='original-model',effort='high',prompt='Preserve instructions',sessionId='preserve-session',
                         createdBy='Fixture',createdAt=123,owner='owner-id',sharedCodexLogin=True)
        self.file=self.data/'workspace/.agent-office/workers.json'
        self.file.write_text(json.dumps([self.worker]))
        self.node()
        state.prepare(self.data,3)

    def test_round_trip_preserves_new_changes_and_runtime_files(self):
        # Override the inherited test with the stronger agent/config roundtrip.
        for target in [2,1,0]:
            self.sql("UPDATE agents SET name='Updated',name_key='updated',desk_id='desk-2',role='supervisor',tenure='permanent'")
            state.prepare(self.data,target)
            self.assertEqual(self.sql('PRAGMA user_version'),[(target,)])
            restored=json.loads(self.file.read_text())[0]
            self.assertEqual(restored['name'],'Updated');self.assertEqual(restored['deskId'],'desk-2')
            self.assertEqual(restored['assignment'],dict(role='supervisor',tenure='permanent'))
            for key in ['model','effort','prompt','sessionId','owner','sharedCodexLogin']:
                self.assertEqual(restored[key],self.worker[key])
            self.node()
            self.assertEqual(self.sql('SELECT id,name,desk_id,role,tenure FROM agents'),[('aabbccddeeff','Updated','desk-2','supervisor','permanent')])
            self.assertEqual((self.data/'workers.json').read_text(),'preserve agent sessions')

    def test_a_compatible_release_does_not_export_or_remove_offices(self):
        before=self.file.read_bytes();state.prepare(self.data,3)
        self.assertEqual(self.sql('PRAGMA user_version'),[(3,)])
        self.assertEqual(before,self.file.read_bytes())

    def test_unexpected_json_is_never_overwritten(self):
        original=self.file.read_bytes();self.file.write_text('external change')
        with self.assertRaises((ValueError,json.JSONDecodeError)):state.prepare(self.data,2)
        self.assertEqual(self.sql('PRAGMA user_version'),[(3,)])
        self.assertEqual(self.file.read_text(),'external change')
        self.file.write_bytes(original)

    def test_failed_export_keeps_database_and_removes_only_its_temporary_file(self):
        before=self.file.read_bytes()
        with patch.object(state.os,'replace',side_effect=OSError('injected agent export failure')):
            with self.assertRaises(OSError):state.prepare(self.data,2)
        self.assertEqual(self.sql('PRAGMA user_version'),[(3,)])
        self.assertEqual(self.file.read_bytes(),before)
        self.assertEqual(list(self.data.rglob('.offices-rollback-*')),[])

    def test_missing_workspace_is_not_recreated_by_a_downgrade(self):
        workspace=self.data/'workspace';workspace.rename(self.data/'unavailable-workspace')
        with self.assertRaisesRegex(ValueError,'Workspace agenti non disponibile'):state.prepare(self.data,2)
        self.assertEqual(self.sql('PRAGMA user_version'),[(3,)])
        self.assertFalse(workspace.exists())

    def test_forward_updates_are_not_blocked_but_unknown_down_conversions_are(self):
        state.prepare(self.data,4);self.assertEqual(self.sql('PRAGMA user_version'),[(3,)])
        self.sql('PRAGMA user_version=8')
        with self.assertRaisesRegex(ValueError,'piu recente'):state.prepare(self.data,3)
        self.assertEqual(self.sql('PRAGMA user_version'),[(8,)])

    def test_failed_plan_export_leaves_no_temporary_file_or_schema_changes(self):
        self.test_failed_export_keeps_database_and_removes_only_its_temporary_file()

    def test_unknown_target_and_missing_database(self):
        super().test_unknown_target_and_missing_database()

    def test_missing_snapshot_blocks_conversion_without_deleting_sql_identities(self):
        self.file.unlink()
        with self.assertRaisesRegex(ValueError,'non coerente'):state.prepare(self.data,2)
        self.assertEqual(self.sql('PRAGMA user_version'),[(3,)])
        self.assertEqual(self.sql('SELECT id FROM agents'),[('aabbccddeeff',)])

    def test_pending_before_commit_restores_old_file_before_export(self):
        self.pending(committed=False)
        state.prepare(self.data,2)
        restored=json.loads(self.file.read_text())[0]
        self.assertEqual(restored['name'],'Pixel');self.assertEqual(restored['model'],'original-model')
        self.assertFalse(self.file.with_name('workers.pending.json').exists())

    def test_pending_after_commit_keeps_new_identity_and_settings(self):
        self.pending(committed=True)
        state.prepare(self.data,2)
        restored=json.loads(self.file.read_text())[0]
        self.assertEqual(restored['name'],'Committed');self.assertEqual(restored['model'],'new-model')
        self.assertFalse(self.file.with_name('workers.pending.json').exists())

    def pending(self,committed):
        import base64,hashlib
        before=self.file.read_bytes();runtime=dict(self.worker,model='new-model')
        for key in ['name','deskId','kind','owner','createdBy','createdAt']:runtime.pop(key,None)
        after=json.dumps([runtime]).encode();self.file.write_bytes(after)
        if committed:
            self.sql("UPDATE agents SET name='Committed',name_key='committed'")
            self.sql('UPDATE offices SET agents_revision=2')
        self.file.with_name('workers.pending.json').write_text(json.dumps(dict(base=1,next=2,before=base64.b64encode(before).decode(),after=hashlib.sha256(after).hexdigest())))



class AgentSettingsStateTest(unittest.TestCase):
    node=ConfigurationStateTest.node
    sql=ConfigurationStateTest.sql

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='aop-settings-rollback-');self.addCleanup(self.tmp.cleanup)
        self.data=Path(self.tmp.name)
        self.defs=[dict(id='docs',name='Docs',dir=str(self.data/'workspace'),palette=0,addedBy='Fixture',addedAt=1)]
        self.file=self.data/'workspace/.agent-office/workers.json';self.file.parent.mkdir(parents=True)
        self.worker=dict(id='aabbccddeeff',name='Pixel',deskId='desk-1',kind='agent',provider='codex',runtime='docker',paused=True,model='old-model',effort='high',prompt='Old',color='#112233',sessionId='session-retained',hookToken='hook-retained',sharedCodexLogin=True,containerEngine=dict(model='active-model',effort='low'),appearance=dict(model='female',hairstyle='bun',colors=dict(bow='#abcdef')))
        self.file.write_text(json.dumps([self.worker]));(self.data/'floors.json').write_text(json.dumps(self.defs));self.node();state.prepare(self.data,4)

    def test_latest_settings_survive_every_supported_downgrade_and_upgrade(self):
        for target in [3,2,1,0]:
            self.sql("UPDATE agent_settings SET model='new-model',effort='low',prompt='Latest',color='#abcdef',revision=revision+1")
            state.prepare(self.data,target)
            self.assertEqual(self.sql('PRAGMA user_version'),[(target,)])
            w=json.loads(self.file.read_text())[0]
            for k,v in dict(model='new-model',effort='low',prompt='Latest',color='#abcdef',sessionId='session-retained',hookToken='hook-retained',containerEngine=dict(model='active-model',effort='low')).items():self.assertEqual(w[k],v)
            self.node();self.assertEqual(self.sql('SELECT model,effort,prompt,color FROM agent_settings'),[('new-model','low','Latest','#abcdef')])
            self.assertEqual(self.sql('PRAGMA foreign_key_check'),[])

    def test_compatible_version_does_not_change_runtime_or_configuration(self):
        before=self.file.read_bytes();state.prepare(self.data,4);self.assertEqual(self.file.read_bytes(),before);self.assertEqual(self.sql('PRAGMA user_version'),[(4,)])

    def test_cleared_settings_remove_legacy_cache_values(self):
        self.sql('UPDATE agent_settings SET model=NULL,effort=NULL,prompt=NULL,color=NULL,appearance_json=NULL')
        state.prepare(self.data,3);w=json.loads(self.file.read_text())[0]
        for key in ['model','effort','prompt','color','appearance']:self.assertNotIn(key,w)
        self.node();self.assertEqual(self.sql('SELECT model,effort,prompt,color,appearance_json FROM agent_settings'),[(None,None,None,None,None)])

    def test_failed_export_preserves_schema4_and_sources(self):
        before=self.file.read_bytes()
        with patch.object(state.os,'replace',side_effect=OSError('settings export failure')):
            with self.assertRaises(OSError):state.prepare(self.data,3)
        self.assertEqual(self.sql('PRAGMA user_version'),[(4,)]);self.assertEqual(self.file.read_bytes(),before)
        self.assertEqual(list(self.data.rglob('.offices-rollback-*')),[])
        state.prepare(self.data,3);self.assertEqual(self.sql('PRAGMA user_version'),[(3,)])

    def test_missing_settings_or_runtime_blocks_conversion_without_deleting_sql(self):
        self.sql('DELETE FROM agent_settings')
        with self.assertRaisesRegex(ValueError,'Impostazioni agenti non coerenti'):state.prepare(self.data,3)
        self.assertEqual(self.sql('PRAGMA user_version'),[(4,)])
        self.assertEqual(self.sql('SELECT id FROM agents'),[('aabbccddeeff',)])

    def test_missing_workspace_is_not_recreated(self):
        self.file.parent.parent.rename(self.data/'unavailable')
        with self.assertRaisesRegex(ValueError,'Workspace agenti non disponibile'):state.prepare(self.data,3)
        self.assertEqual(self.sql('PRAGMA user_version'),[(4,)])

    def test_unknown_newer_schema_is_not_downgraded(self):
        self.sql('PRAGMA user_version=8')
        with self.assertRaisesRegex(ValueError,'piu recente'):state.prepare(self.data,4)
        self.assertEqual(self.sql('PRAGMA user_version'),[(8,)])


class OfficeBindingsStateTest(unittest.TestCase):
    node=ConfigurationStateTest.node
    sql=ConfigurationStateTest.sql

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='aop-bindings-rollback-');self.addCleanup(self.tmp.cleanup)
        self.data=Path(self.tmp.name)
        self.defs=[dict(id='docs',name='Docs',dir=str(self.data/'workspace'),repo='uffici/Original',forgejoId=101,palette=0,addedBy='Fixture',addedAt=1)]
        self.file=self.data/'workspace/.agent-office/workers.json';self.file.parent.mkdir(parents=True)
        self.worker=dict(id='aabbccddeeff',name='Pixel',deskId='desk-1',kind='agent',provider='codex',model='original-model',color='#112233',sessionId='keep-session',createdBy='Fixture',createdAt=1)
        self.file.write_text(json.dumps([self.worker]));(self.data/'floors.json').write_text(json.dumps(self.defs));self.node();state.prepare(self.data,5)

    def test_latest_bindings_survive_every_downgrade_and_upgrade(self):
        for target in [4,3,2,1,0]:
            self.sql("UPDATE office_bindings SET repository='uffici/Latest',forgejo_id=999,revision=revision+1")
            state.prepare(self.data,target);self.assertEqual(self.sql('PRAGMA user_version'),[(target,)])
            if target:self.assertEqual(self.sql('SELECT workspace,repository,forgejo_id FROM offices'),[(self.defs[0]['dir'],'uffici/Latest',999)])
            current=self.node();self.assertEqual(current[0]['repo'],'uffici/Latest');self.assertEqual(current[0]['forgejoId'],999)
            self.assertEqual(self.sql('SELECT id FROM agents'),[('aabbccddeeff',)]);self.assertEqual(self.sql('PRAGMA foreign_key_check'),[])
            self.assertEqual(self.sql('SELECT model FROM agent_settings'),[('original-model',)])

    def test_workspace_changes_and_session_files_survive_schema4_rollback(self):
        import shutil
        moved=self.data/'moved';shutil.copytree(self.file.parent.parent,moved)
        self.sql('UPDATE office_bindings SET workspace=?,revision=revision+1',(str(moved),))
        before=self.sql('SELECT * FROM agents');settings=self.sql('SELECT * FROM agent_settings')
        state.prepare(self.data,4);self.assertEqual(self.sql('SELECT workspace FROM offices'),[(str(moved),)])
        self.assertEqual(self.sql('SELECT * FROM agents'),before);self.assertEqual(self.sql('SELECT * FROM agent_settings'),settings)
        self.assertEqual(self.node()[0]['dir'],str(moved))

    def test_failed_parent_rebuild_preserves_schema5_and_can_be_retried(self):
        self.sql("CREATE TRIGGER reject_bindings_rollback BEFORE DELETE ON schema_migrations WHEN OLD.version=5 BEGIN SELECT RAISE(ABORT,'injected binding rollback failure'); END")
        before=self.file.read_bytes()
        with self.assertRaisesRegex(sqlite3.IntegrityError,'injected binding rollback failure'):state.prepare(self.data,4)
        self.assertEqual(self.sql('PRAGMA user_version'),[(5,)]);self.assertEqual(self.file.read_bytes(),before)
        self.assertEqual(self.sql("SELECT name FROM sqlite_schema WHERE name='offices_restore'"),[])
        self.sql('DROP TRIGGER reject_bindings_rollback');state.prepare(self.data,4);self.assertEqual(self.sql('PRAGMA foreign_key_check'),[])

    def test_missing_binding_blocks_conversion_without_hiding_offices(self):
        self.sql('DELETE FROM office_bindings')
        with self.assertRaisesRegex(ValueError,'incompleti'):state.prepare(self.data,4)
        self.assertEqual(self.sql('PRAGMA user_version'),[(5,)]);self.assertEqual(self.sql('SELECT id FROM offices'),[('docs',)])

    def test_unknown_columns_are_never_discarded_by_parent_rebuilding(self):
        for table in ['offices','office_bindings']:
            self.sql('ALTER TABLE '+table+" ADD COLUMN retained TEXT DEFAULT 'keep-value'")
            with self.assertRaisesRegex(ValueError,'Colonne personalizzate'):state.prepare(self.data,4)
            self.assertEqual(self.sql('SELECT retained FROM '+table),[('keep-value',)])
            self.assertEqual(self.sql('PRAGMA user_version'),[(5,)])
            self.sql('ALTER TABLE '+table+' DROP COLUMN retained')

    def test_custom_sql_objects_are_preserved(self):
        self.sql('CREATE TRIGGER retained_office_trigger BEFORE UPDATE ON offices BEGIN SELECT 1; END')
        with self.assertRaisesRegex(ValueError,'personalizzati'):state.prepare(self.data,4)
        self.assertEqual(self.sql('PRAGMA user_version'),[(5,)]);self.assertEqual(self.sql("SELECT name FROM sqlite_schema WHERE name='retained_office_trigger'"),[('retained_office_trigger',)])

    def test_compatible_version_is_a_noop(self):
        before=self.sql('SELECT * FROM office_bindings');runtime=self.file.read_bytes();state.prepare(self.data,5)
        self.assertEqual(self.sql('SELECT * FROM office_bindings'),before);self.assertEqual(self.file.read_bytes(),runtime)

    def pending(self,committed):
        import base64,hashlib
        before=self.file.read_bytes();after=json.dumps([dict(self.worker,sessionId='new-session')]).encode();self.file.write_bytes(after)
        if committed:self.sql('UPDATE offices SET agents_revision=agents_revision+1')
        self.file.with_name('workers.pending.json').write_text(json.dumps(dict(base=1,next=2,before=base64.b64encode(before).decode(),after=hashlib.sha256(after).hexdigest())))
        state.prepare(self.data,4)
        self.assertEqual(json.loads(self.file.read_text())[0]['sessionId'],'new-session' if committed else 'keep-session')
        self.assertFalse(self.file.with_name('workers.pending.json').exists())

    def test_pending_before_commit_recovers_through_the_binding(self):self.pending(False)
    def test_pending_after_commit_recovers_through_the_binding(self):self.pending(True)

class AgentContainersStateTest(unittest.TestCase):
    node=ConfigurationStateTest.node
    sql=ConfigurationStateTest.sql

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='aop-container-rollback-');self.addCleanup(self.tmp.cleanup)
        self.data=Path(self.tmp.name)
        self.defs=[dict(id='docs',name='Docs',dir=str(self.data/'workspace'),palette=0,addedBy='Fixture',addedAt=1)]
        self.file=self.data/'workspace/.agent-office/workers.json';self.file.parent.mkdir(parents=True)
        self.workers=[dict(id='aabbccddeeff',name='Pixel',deskId='desk-1',kind='agent',provider='codex',runtime='docker',paused=True,sharedCodexLogin=True,model='saved-model',sessionId='keep-session',hookToken='keep-hook',containerEngine=dict(model='active-model',effort='low'),createdBy='Fixture',createdAt=1),dict(id='bbccddeeff00',name='Console',deskId='desk-2',kind='shell',createdBy='Fixture',createdAt=2)]
        self.file.write_text(json.dumps(self.workers));(self.data/'floors.json').write_text(json.dumps(self.defs));self.node();state.prepare(self.data,6)

    def test_latest_choices_survive_every_downgrade_and_upgrade(self):
        for target in [5,4,3,2,1,0]:
            self.sql("UPDATE agent_containers SET paused=0,shared_login=0,revision=revision+1 WHERE runtime='docker'")
            state.prepare(self.data,target);self.assertEqual(self.sql('PRAGMA user_version'),[(target,)])
            rows=json.loads(self.file.read_text());self.assertEqual(rows[0]['runtime'],'docker');self.assertFalse(rows[0]['paused']);self.assertNotIn('sharedCodexLogin',rows[0]);self.assertEqual(rows[0]['sessionId'],'keep-session');self.assertEqual(rows[0]['containerEngine'],dict(model='active-model',effort='low'))
            for key in ['runtime','paused','sharedCodexLogin']:self.assertNotIn(key,rows[1])
            self.node();self.assertEqual(self.sql("SELECT runtime,shared_login,paused FROM agent_containers ORDER BY agent_id"),[('docker',0,0),('host',0,0)]);self.assertEqual(self.sql('PRAGMA foreign_key_check'),[])

    def test_compatible_version_is_a_noop(self):
        before=self.file.read_bytes();rows=self.sql('SELECT * FROM agent_containers');state.prepare(self.data,6)
        self.assertEqual(self.file.read_bytes(),before);self.assertEqual(self.sql('SELECT * FROM agent_containers'),rows)

    def test_missing_profile_blocks_conversion_without_deleting_sql(self):
        self.sql("DELETE FROM agent_containers WHERE runtime='docker'")
        with self.assertRaisesRegex(ValueError,'incompleti'):state.prepare(self.data,5)
        self.assertEqual(self.sql('PRAGMA user_version'),[(6,)]);self.assertEqual(len(self.sql('SELECT * FROM agents')),2)

    def test_missing_workspace_is_not_recreated(self):
        self.file.parent.parent.rename(self.data/'unavailable')
        with self.assertRaisesRegex(ValueError,'Workspace runtime non disponibile'):state.prepare(self.data,5)
        self.assertEqual(self.sql('PRAGMA user_version'),[(6,)])

    def test_missing_or_malformed_runtime_blocks_export(self):
        for content in ['{}','invalid json','[]']:
            self.file.write_text(content)
            with self.assertRaises((ValueError,json.JSONDecodeError)):state.prepare(self.data,5)
            self.assertEqual(self.sql('PRAGMA user_version'),[(6,)]);self.assertEqual(self.file.read_text(),content)

    def test_unknown_columns_and_sql_objects_are_not_discarded(self):
        self.sql("ALTER TABLE agent_containers ADD COLUMN retained TEXT DEFAULT 'keep'")
        with self.assertRaisesRegex(ValueError,'personalizzate'):state.prepare(self.data,5)
        self.assertEqual(self.sql('SELECT retained FROM agent_containers'),[('keep',),('keep',)])
        self.sql('ALTER TABLE agent_containers DROP COLUMN retained')
        self.sql('CREATE TRIGGER retained_runtime_trigger BEFORE UPDATE ON agent_containers BEGIN SELECT 1; END')
        with self.assertRaisesRegex(ValueError,'personalizzati'):state.prepare(self.data,5)
        self.assertEqual(self.sql('PRAGMA user_version'),[(6,)])

    def test_failed_file_export_preserves_schema6_and_can_be_retried(self):
        before=self.file.read_bytes()
        with patch.object(state.os,'replace',side_effect=OSError('injected runtime export failure')):
            with self.assertRaises(OSError):state.prepare(self.data,5)
        self.assertEqual(self.file.read_bytes(),before);self.assertEqual(self.sql('PRAGMA user_version'),[(6,)])
        self.assertEqual(list(self.data.rglob('.offices-rollback-*')),[])
        state.prepare(self.data,5);self.assertEqual(self.sql('PRAGMA user_version'),[(5,)])

    def test_failed_sql_commit_after_export_preserves_latest_profiles_and_retry(self):
        self.sql("UPDATE agent_containers SET paused=0,shared_login=0 WHERE runtime='docker'")
        self.sql("CREATE TRIGGER reject_runtime_rollback BEFORE DELETE ON schema_migrations WHEN OLD.version=6 BEGIN SELECT RAISE(ABORT,'runtime rollback failed'); END")
        with self.assertRaisesRegex(sqlite3.IntegrityError,'runtime rollback failed'):state.prepare(self.data,5)
        self.assertEqual(self.sql('PRAGMA user_version'),[(6,)]);self.assertEqual(self.sql("SELECT paused,shared_login FROM agent_containers WHERE runtime='docker'"),[(0,0)])
        self.sql('DROP TRIGGER reject_runtime_rollback');state.prepare(self.data,5);self.node()
        self.assertEqual(self.sql("SELECT paused,shared_login FROM agent_containers WHERE runtime='docker'"),[(0,0)])

    def pending(self,committed):
        import base64,hashlib
        before=self.file.read_bytes();rows=[dict(w) for w in self.workers];rows[0]['sessionId']='new-session';after=json.dumps(rows).encode();self.file.write_bytes(after)
        if committed:
            self.sql('UPDATE offices SET agents_revision=agents_revision+1');self.sql("UPDATE agent_containers SET paused=0 WHERE runtime='docker'")
        self.file.with_name('workers.pending.json').write_text(json.dumps(dict(base=1,next=2,before=base64.b64encode(before).decode(),after=hashlib.sha256(after).hexdigest())))
        state.prepare(self.data,5);row=json.loads(self.file.read_text())[0]
        self.assertEqual(row['sessionId'],'new-session' if committed else 'keep-session');self.assertEqual(row['paused'],not committed)
        self.assertFalse(self.file.with_name('workers.pending.json').exists())

    def test_pending_before_commit_recovers_before_export(self):self.pending(False)
    def test_pending_after_commit_keeps_latest_choice(self):self.pending(True)


class AgentForgeBindingsStateTest(unittest.TestCase):
    node=ConfigurationStateTest.node
    sql=ConfigurationStateTest.sql

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='aop-forge-rollback-');self.addCleanup(self.tmp.cleanup);self.data=Path(self.tmp.name)
        self.runtime=self.data/'runtime';self.private=self.runtime/'forgejo-identities';self.private.mkdir(parents=True)
        env=patch.dict(os.environ,AGENT_OFFICE_CODEX_RUNTIME=str(self.runtime));env.start();self.addCleanup(env.stop)
        self.defs=[dict(id='docs',name='Docs',dir=str(self.data/'workspace'),repo='offices/docs',forgejoId=101,palette=0,addedBy='Fixture',addedAt=1)]
        self.file=self.data/'workspace/.agent-office/workers.json';self.file.parent.mkdir(parents=True)
        self.ids=['aabbccddeeff','bbccddeeff00'];workers=[]
        for i,id in enumerate(self.ids):
            workers.append(dict(id=id,name='Agent'+str(i),deskId='desk-'+str(i+1),kind='agent',provider='codex',runtime='docker',paused=True,assignment=dict(role='operator',tenure='permanent'),createdBy='Fixture',createdAt=1))
            (self.private/(id+'.json')).write_text(json.dumps(dict(id=id,floor='docs',issuer='http://127.0.0.1:1234',login='aop-'+id,userId=11+i,teamId=21+i,tokenId=31+i,repository='offices/docs',repositoryId=101,role='operator',tenure='permanent',status='ready',password='private-password-'+str(i),secret='private-token-'+str(i))))
        self.file.write_text(json.dumps(workers));(self.data/'floors.json').write_text(json.dumps(self.defs));self.node()

    def prepare(self,target):state.prepare(self.data,target,self.runtime)
    def credential(self):return self.private/(self.ids[0]+'.json')

    def test_latest_bindings_and_secrets_survive_every_downgrade_and_upgrade(self):
        for target in [6,5,4,3,2,1,0]:
            self.sql("UPDATE agent_forgejo_bindings SET role='supervisor',token_id=99,error='Latest',revision=revision+1 WHERE agent_id=?",(self.ids[0],))
            # A normal schema7 writer leaves only these private values in the secret store.
            self.credential().write_text(json.dumps(dict(id=self.ids[0],password='private-password-0',secret='rotated-private-token')))
            self.prepare(target);self.assertEqual(self.sql('PRAGMA user_version'),[(target,)])
            row=json.loads(self.credential().read_text());self.assertEqual(row['role'],'supervisor');self.assertEqual(row['tokenId'],99);self.assertEqual(row['error'],'Latest');self.assertEqual(row['secret'],'rotated-private-token');self.assertEqual(row['floor'],'docs')
            self.node();self.assertEqual(self.sql('SELECT role,token_id,error FROM agent_forgejo_bindings WHERE agent_id=?',(self.ids[0],)),[('supervisor',99,'Latest')]);self.assertEqual(self.sql('PRAGMA foreign_key_check'),[])

    def test_compatible_version_does_not_export_or_require_runtime(self):
        before=self.credential().read_bytes();rows=self.sql('SELECT * FROM agent_forgejo_bindings');state.prepare(self.data,7)
        self.assertEqual(self.credential().read_bytes(),before);self.assertEqual(self.sql('SELECT * FROM agent_forgejo_bindings'),rows)

    def test_missing_runtime_or_credential_blocks_conversion(self):
        with self.assertRaisesRegex(ValueError,'Runtime Forgejo richiesto'):state.prepare(self.data,6)
        self.credential().unlink()
        with self.assertRaisesRegex(ValueError,'non disponibile'):self.prepare(6)
        self.assertEqual(self.sql('PRAGMA user_version'),[(7,)])

    def test_invalid_credential_is_preserved(self):
        for text in ['{}','invalid json',json.dumps(dict(id='other',password='private'))]:
            self.credential().write_text(text)
            with self.assertRaises(ValueError):self.prepare(6)
            self.assertEqual(self.credential().read_text(),text);self.assertEqual(self.sql('PRAGMA user_version'),[(7,)])

    def test_unknown_columns_and_sql_objects_are_never_discarded(self):
        self.sql("ALTER TABLE agent_forgejo_bindings ADD COLUMN retained TEXT DEFAULT 'keep'")
        with self.assertRaisesRegex(ValueError,'personalizzate'):self.prepare(6)
        self.assertEqual(self.sql('SELECT retained FROM agent_forgejo_bindings'),[('keep',),('keep',)])
        self.sql('ALTER TABLE agent_forgejo_bindings DROP COLUMN retained');self.sql('CREATE TRIGGER retained_forge_trigger BEFORE UPDATE ON agent_forgejo_bindings BEGIN SELECT 1; END')
        with self.assertRaisesRegex(ValueError,'personalizzati'):self.prepare(6)
        self.assertEqual(self.sql('PRAGMA user_version'),[(7,)])

    def test_failed_export_keeps_schema7_sources_and_can_be_retried(self):
        before=self.credential().read_bytes()
        with patch.object(state.os,'replace',side_effect=OSError('injected forge export failure')):
            with self.assertRaises(OSError):self.prepare(6)
        self.assertEqual(self.sql('PRAGMA user_version'),[(7,)]);self.assertEqual(self.credential().read_bytes(),before)
        self.assertEqual(list(self.private.glob('.offices-rollback-*')),[]);self.prepare(6)

    def test_failed_commit_after_export_preserves_latest_binding_and_retry(self):
        self.sql("UPDATE agent_forgejo_bindings SET error='Latest',revision=revision+1")
        self.sql("CREATE TRIGGER reject_forge_rollback BEFORE DELETE ON schema_migrations WHEN OLD.version=7 BEGIN SELECT RAISE(ABORT,'forge rollback failed'); END")
        with self.assertRaisesRegex(sqlite3.IntegrityError,'forge rollback failed'):self.prepare(6)
        self.assertEqual(self.sql('PRAGMA user_version'),[(7,)]);self.assertEqual(self.sql('SELECT error FROM agent_forgejo_bindings'),[('Latest',),('Latest',)])
        self.sql('DROP TRIGGER reject_forge_rollback');self.prepare(6);self.node();self.assertEqual(self.sql('SELECT error FROM agent_forgejo_bindings'),[('Latest',),('Latest',)])

    def pending(self,committed,foreign=False):
        import base64,hashlib
        file=self.credential();before=file.read_bytes();after=json.dumps(dict(id=self.ids[0],password='private-password-0',secret='after-private')).encode();file.write_bytes(after)
        if committed:self.sql("UPDATE agent_forgejo_bindings SET revision=2,error='Committed' WHERE agent_id=?",(self.ids[0],))
        pending=file.with_name(file.stem+'.pending.json');pending.write_text(json.dumps(dict(database=str(self.data/('other.sqlite3' if foreign else 'configuration.sqlite3')),base=1,next=2,before=base64.b64encode(before).decode(),after=hashlib.sha256(after).hexdigest())))
        return pending

    def test_pending_before_commit_recovers_original_secret(self):
        pending=self.pending(False);self.prepare(6);self.assertEqual(json.loads(self.credential().read_text())['secret'],'private-token-0');self.assertFalse(pending.exists())

    def test_pending_after_commit_keeps_new_secret_and_metadata(self):
        pending=self.pending(True);self.prepare(6);row=json.loads(self.credential().read_text());self.assertEqual(row['secret'],'after-private');self.assertEqual(row['error'],'Committed');self.assertFalse(pending.exists())

    def test_foreign_journal_and_external_secret_change_are_not_overwritten(self):
        pending=self.pending(False,True);original=self.credential().read_bytes()
        with self.assertRaisesRegex(ValueError,'altra installazione'):self.prepare(6)
        self.assertEqual(self.credential().read_bytes(),original);pending.unlink();self.pending(False);self.credential().write_text('external change')
        with self.assertRaisesRegex(ValueError,'modificata esternamente'):self.prepare(6)
        self.assertEqual(self.credential().read_text(),'external change');self.assertEqual(self.sql('PRAGMA user_version'),[(7,)])

    def test_initial_uncommitted_binding_cleans_only_its_new_secret(self):
        import hashlib
        id='112233445566';file=self.private/(id+'.json');after=json.dumps(dict(id=id,password='new-private')).encode();file.write_bytes(after)
        pending=self.private/(id+'.pending.json');pending.write_text(json.dumps(dict(database=str(self.data/'configuration.sqlite3'),base=0,next=1,before=None,after=hashlib.sha256(after).hexdigest())))
        self.prepare(6);self.assertFalse(file.exists());self.assertFalse(pending.exists());self.assertTrue(self.credential().is_file())


if __name__ == '__main__':
    unittest.main()
