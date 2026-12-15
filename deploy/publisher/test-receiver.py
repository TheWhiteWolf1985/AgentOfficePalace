"""Linux/non-root integration tests with real Git and SQLite; no external targets."""
from pathlib import Path
import hashlib,io,json,os,runpy,sqlite3,subprocess,tempfile,unittest,uuid
module=runpy.run_path(str(Path(__file__).with_name('receiver.py')))
Receiver,Closed,canonical,digest=module['Receiver'],module['Closed'],module['canonical'],module['digest']


class RegistryTests(unittest.TestCase):
    def test_only_approved_document_backlinks_may_change(self):
        registry_change = module['registry_change']
        scope = {'pages/approved.md'}
        before = b'{"revision":1,"sources":[{"id":"S1","path":"source/S1.md","pages":["pages/a.md","pages/b.md"]}]}'
        accepted = before.replace(b'"pages/b.md"]', b'"pages/b.md","pages/approved.md"]')
        registry_change(before, accepted, scope)
        registry_change(before, accepted, scope, {'S1'})
        with self.assertRaisesRegex(Closed, 'REGISTRY_FOREIGN_SOURCE_CHANGED'):
            registry_change(before, accepted, scope, {'S2'})
        registry_change(accepted, before, scope)
        for after in [
            accepted.replace(b'"revision":1', b'"revision":2'),
            accepted.replace(b'source/S1.md', b'source/other.md'),
            accepted.replace(b'pages/approved.md', b'pages/other.md'),
            accepted.replace(b'"pages/a.md","pages/b.md"', b'"pages/b.md","pages/a.md"'),
            accepted.replace(b'"id":"S1"', b'"id":"S1","id":"S1"'),
        ]:
            with self.subTest(after=after), self.assertRaises(Closed):
                registry_change(before, after, scope)


@unittest.skipIf(os.getuid()==0,'receiver deliberately rejects root; run as dedicated QA UID')
class TargetTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='aop-publisher-');self.root=Path(self.temp.name);self.remote=self.root/'remote.git';self.seed=self.root/'seed';self.checkout=self.root/'checkout';self.state=self.root/'state';self.state.mkdir(mode=0o700)
        self.env=dict(os.environ,GIT_CONFIG_GLOBAL='/dev/null',GIT_CONFIG_NOSYSTEM='1',GIT_AUTHOR_NAME='Synthetic',GIT_AUTHOR_EMAIL='qa@office.invalid',GIT_COMMITTER_NAME='Synthetic',GIT_COMMITTER_EMAIL='qa@office.invalid')
        self.git('init','--bare',str(self.remote));self.git('init','-b','main',str(self.seed));(self.seed/'pages').mkdir();(self.seed/'indexes').mkdir()
        (self.seed/'pages/old.md').write_text('# Old\n');(self.seed/'indexes/Home.md').write_text('# Index\n');(self.seed/'.gitignore').write_text('pages/ignored.md\n')
        for name in ['local.md','local-delete.md','rename.md']:(self.seed/'pages'/name).write_text('# Local baseline\n')
        self.git('-C',str(self.seed),'add','.');self.git('-C',str(self.seed),'commit','-m','Synthetic base');self.git('-C',str(self.seed),'push',str(self.remote),'main');self.git('clone','-b','main',str(self.remote),str(self.checkout))
        self.git('-C',str(self.checkout),'remote','set-url','origin','https://fixture.invalid/test/documents.git')
        self.cfg=dict(version=1,id='synthetic',instance=str(uuid.uuid4()),office='documents',repositoryId=1,checkout=str(self.checkout),state=str(self.state),remote='https://fixture.invalid/test/documents.git',branch='main',allowed=['pages/','indexes/'],protected=['pages/private/'],maxFiles=32,maxFileBytes=1048576,maxTotalBytes=4194304)
        self.base=self.git('-C',str(self.seed),'rev-parse','HEAD').decode().strip()
        self.files=[]
        for name,value,old in [('indexes/Home.md','# Updated index\n','# Index\n'),('pages/new.md','# É 🧪\n',None),('pages/old.md','# New\n','# Old\n')]:
            data=value.encode();(self.seed/name).write_bytes(data);self.files.append(dict(path=name,operation='update'if old else'create',before=digest(old.encode())if old else None,after=digest(data),bytes=len(data)))
        self.commit()
        self.job=dict(version=1,target='synthetic',instance=self.cfg['instance'],office='documents',request=str(uuid.uuid4()),revision=1,attempt=1,repositoryId=1,base=self.base,merge=self.merge,changeSet=digest(dict(version=1,base=self.base,files=self.files)),files=self.files)
    def tearDown(self):self.temp.cleanup()
    def git(self,*args):return subprocess.check_output(['git',*args],env=self.env,stderr=subprocess.DEVNULL)
    def commit(self):
        self.git('-C',str(self.seed),'add','.');self.git('-C',str(self.seed),'commit','-m','Synthetic revision');self.merge=self.git('-C',str(self.seed),'rev-parse','HEAD').decode().strip();self.git('-C',str(self.seed),'push',str(self.remote),'main')
    def runner(self,repo,args,env,limit):
        if args[:3]==['fetch','--no-tags','origin']:args=['fetch','--no-tags',str(self.remote),*args[3:]]
        return module['git'](repo,args,env,limit)
    def receiver(self):return Receiver(self.cfg,self.runner)
    def test_only_derived_registry_backlinks_can_be_published(self):
        registry = module['REGISTRY']
        name = 'pages/old.md'
        data = {'sources': [{'id':'src','pages':[],'history':[1]}]}
        encode = lambda: (json.dumps(data,ensure_ascii=False,indent=2)+'\n').encode()
        before = encode()
        path = self.seed/registry
        path.parent.mkdir(parents=True)
        path.write_bytes(before)
        self.commit()
        self.git('-C',str(self.checkout),'fetch',str(self.remote),'main')
        self.git('-C',str(self.checkout),'merge','--ff-only','FETCH_HEAD')
        self.base = self.merge
        page = b'---\ntipo: "registro"\nfonti: ["src"]\n---\n'
        (self.seed/name).write_bytes(page)
        data['sources'][0]['pages'] = [name]
        def prepare():
            path.write_bytes(encode())
            self.commit()
            files = [dict(path=p,operation='update',before=digest(old),after=digest(new),bytes=len(new))
                     for p,old,new in [(registry,before,encode()), (name,b'# New\n',page)]]
            self.job.update(merge=self.merge,base=self.base,files=files,changeSet=digest(dict(version=1,base=self.base,files=files)))
        prepare()
        with self.assertRaises(Closed):
            self.receiver().apply('publish',self.job)
        self.cfg['wikiBacklinks']=True
        data['sources'][0]['history'] = []
        prepare()
        with self.assertRaisesRegex(Closed,'INVALID_SOURCE_BACKLINKS'):
            self.receiver().apply('publish',self.job)
        self.assertEqual((self.checkout/registry).read_bytes(),before)
        data['sources'][0]['history'] = [1]
        prepare()
        receipt=self.receiver().apply('publish',self.job)
        self.assertEqual(receipt,self.receiver().apply('verify',self.job))
        self.assertEqual((self.checkout/registry).read_bytes(),encode())
    def test_receipt_replay_verify_and_remote_advancement(self):
        r=self.receiver();receipt=r.apply('publish',self.job);self.assertEqual(receipt['merge'],self.merge);self.assertEqual(receipt['digest'],digest({k:v for k,v in receipt.items()if k!='digest'}));self.assertEqual(receipt,r.apply('publish',self.job));self.assertEqual(receipt,r.apply('verify',self.job))
        (self.seed/'pages/later.md').write_text('# Later\n');self.commit()
        with self.assertRaisesRegex(Closed,'REMOTE_ADVANCED'):r.apply('verify',self.job)
    def test_actual_process_loss_after_fast_forward_recovers_same_receipt(self):
        code="""import runpy,os,json,sys
m=runpy.run_path(sys.argv[1]);config=json.loads(sys.argv[2]);job=json.loads(sys.argv[3]);remote=sys.argv[4]
def runner(repo,args,env,limit):
 if args[:3]==['fetch','--no-tags','origin']:args=['fetch','--no-tags',remote,*args[3:]]
 result=m['git'](repo,args,env,limit)
 if args[0]=='merge':os._exit(79)
 return result
m['Receiver'](config,runner).apply('publish',job)
"""
        p=subprocess.run(['python3','-B','-c',code,str(Path(__file__).with_name('receiver.py')),json.dumps(self.cfg),json.dumps(self.job),str(self.remote)],env=self.env);self.assertEqual(p.returncode,79)
        r=self.receiver();self.assertEqual(r.head(),self.merge);receipt=r.apply('publish',self.job);self.assertEqual(receipt,r.apply('verify',self.job))
    def test_dirty_divergent_scope_and_ignored_conflicts_block_without_reset(self):
        r=self.receiver();(self.checkout/'pages/old.md').write_text('local edit')
        with self.assertRaisesRegex(Closed,'TARGET_DIRTY'):r.apply('publish',self.job)
        self.assertEqual((self.checkout/'pages/old.md').read_text(),'local edit');(self.checkout/'pages/old.md').write_text('# Old\n')
        (self.checkout/'pages/new.md').symlink_to(self.checkout/'pages/old.md')
        with self.assertRaisesRegex(Closed,'TARGET_NOT_EXCLUSIVE'):r.apply('publish',self.job)
        (self.checkout/'pages/new.md').unlink()
        job=dict(self.job,files=[dict(self.files[0],operation='delete')])
        with self.assertRaises(Closed):r.apply('publish',job)
        job=dict(self.job,target='other')
        with self.assertRaisesRegex(Closed,'TARGET_BINDING_MISMATCH'):r.apply('publish',job)
        self.assertEqual(r.head(),self.base)
    def test_hidden_delete_is_not_accepted_as_approved_manifest(self):
        (self.seed/'pages/old.md').unlink();self.commit();job=dict(self.job,merge=self.merge)
        with self.assertRaisesRegex(Closed,'UNSUPPORTED_TARGET_CHANGE'):self.receiver().apply('publish',job)
        self.assertEqual(self.receiver().head(),self.base)

    def preserved(self):
        self.cfg['preservePending']=True
        return self.receiver()

    def pending_fixture(self):
        file=self.checkout/'pages/local.md';file.write_text('# Staged 🧪\n');self.git('-C',str(self.checkout),'add','pages/local.md');file.write_text('# Unstaged è 🧪\n')
        (self.checkout/'pages/local-delete.md').unlink()
        self.git('-C',str(self.checkout),'mv','pages/rename.md','pages/renamed.md')
        (self.checkout/'scratch.bin').write_bytes(b'\x00\xff\x01')
        (self.checkout/'pages/ignored.md').write_text('Ignored local content')

    def test_disjoint_staged_unstaged_renamed_deleted_binary_and_ignored_edits_survive(self):
        r=self.preserved();self.pending_fixture();before=r.pending();receipt=r.apply('publish',self.job)
        self.assertEqual(before,r.pending());self.assertEqual(r.head(),self.merge)
        self.assertEqual((self.checkout/'pages/local.md').read_text(),'# Unstaged è 🧪\n')
        self.assertEqual(receipt,r.apply('publish',self.job));self.assertEqual(receipt,r.apply('verify',self.job))
        self.assertEqual(self.git('-C',str(self.checkout),'for-each-ref','--format=%(refname)','refs/stash'),b'')
        with sqlite3.connect(self.state/'publications.sqlite3') as db:
            saved=db.execute('select snapshot,directory from preservations').fetchone();self.assertEqual(json.loads(saved[0]),before)
        folder=Path(saved[1]);snapshot=json.loads((folder/'snapshot.json').read_text());self.assertEqual(snapshot['snapshot'],before)
        for i,file in enumerate(before['files']):
            if not file.get('missing'):
                self.assertEqual(digest((folder/('file-'+str(i))).read_bytes()),file['sha256'])
                self.assertEqual((folder/('file-'+str(i))).stat().st_mode&0o777,0o600)
        self.assertEqual(folder.stat().st_mode&0o777,0o700)

    def test_overlapping_staged_and_unstaged_file_block_before_any_merge(self):
        r=self.preserved();file=self.checkout/'pages/old.md';file.write_text('staged local');self.git('-C',str(self.checkout),'add','pages/old.md');file.write_text('unstaged local')
        before=r.pending()
        with self.assertRaisesRegex(Closed,'TARGET_LOCAL_CONFLICT'):r.apply('publish',self.job)
        self.assertEqual(r.head(),self.base);self.assertEqual(r.pending(),before)
        with sqlite3.connect(self.state/'publications.sqlite3') as db:self.assertEqual(db.execute('select count(*) from jobs').fetchone()[0],0)
        self.assertFalse((self.state/'pending').exists())
        file.write_text('# Old\n');self.git('-C',str(self.checkout),'add','pages/old.md')
        self.assertEqual(r.apply('publish',self.job)['merge'],self.merge)

    def test_untracked_ignored_and_parent_path_collisions_are_never_overwritten(self):
        r=self.preserved();file=self.checkout/'pages/new.md';file.write_text('my local draft')
        (self.checkout/'.git/info/exclude').write_text('pages/new.md\n')
        with self.assertRaisesRegex(Closed,'TARGET_LOCAL_CONFLICT'):r.apply('publish',self.job)
        self.assertEqual(file.read_text(),'my local draft');self.assertEqual(r.head(),self.base)
        file.unlink();file.mkdir();(file/'draft.txt').write_text('nested local draft')
        with self.assertRaisesRegex(Closed,'TARGET_LOCAL_CONFLICT'):r.apply('publish',self.job)
        self.assertEqual((file/'draft.txt').read_text(),'nested local draft')

    def test_case_alias_and_growing_or_shrinking_pending_content_are_rejected(self):
        r=self.preserved();file=self.checkout/'pages/NEW.md';file.write_text('case alias')
        with self.assertRaisesRegex(Closed,'TARGET_LOCAL_CONFLICT'):r.apply('publish',self.job)
        self.assertEqual(file.read_text(),'case alias');self.assertEqual(r.head(),self.base)
        for value in [b'a',b'abc']:
            with self.assertRaisesRegex(Closed,'TARGET_PENDING_CHANGED'):module['bounded_digest'](io.BytesIO(value),2)

    def test_verify_allows_new_unrelated_edits_but_never_a_changed_published_file(self):
        r=self.preserved();receipt=r.apply('publish',self.job)
        (self.checkout/'pages/local.md').write_text('later local edit')
        self.assertEqual(r.apply('verify',self.job),receipt)
        (self.checkout/'pages/old.md').write_text('changed published document')
        with self.assertRaisesRegex(Closed,'TARGET_LOCAL_CONFLICT'):r.apply('verify',self.job)
        self.assertEqual((self.checkout/'pages/old.md').read_text(),'changed published document')

    def interrupted(self, after_merge):
        code="""import runpy,os,json,sys
m=runpy.run_path(sys.argv[1]);config=json.loads(sys.argv[2]);job=json.loads(sys.argv[3]);remote=sys.argv[4];after=sys.argv[5]=='after'
def runner(repo,args,env,limit):
 if args[:3]==['fetch','--no-tags','origin']:args=['fetch','--no-tags',remote,*args[3:]]
 if args[0]=='merge'and not after:os._exit(79)
 result=m['git'](repo,args,env,limit)
 if args[0]=='merge':os._exit(79)
 return result
m['Receiver'](config,runner).apply('publish',job)
"""
        p=subprocess.run(['python3','-B','-c',code,str(Path(__file__).with_name('receiver.py')),json.dumps(self.cfg),json.dumps(self.job),str(self.remote),'after'if after_merge else'before'],env=self.env)
        self.assertEqual(p.returncode,79)

    def test_process_loss_before_fast_forward_resumes_with_original_pending_snapshot(self):
        r=self.preserved();self.pending_fixture();before=r.pending();self.interrupted(False)
        self.assertEqual(r.head(),self.base);self.assertEqual(r.pending(),before)
        receipt=r.apply('publish',self.job);self.assertEqual(r.pending(),before);self.assertEqual(receipt,r.apply('verify',self.job))

    def test_process_loss_after_fast_forward_recovers_without_remerging_or_losing_edits(self):
        r=self.preserved();self.pending_fixture();before=r.pending();self.interrupted(True);self.assertEqual(r.head(),self.merge)
        def runner(repo,args,env,limit):
            self.assertNotEqual(args[0],'merge');return self.runner(repo,args,env,limit)
        receiver=Receiver(self.cfg,runner);receipt=receiver.apply('publish',self.job)
        self.assertEqual(receiver.pending(),before);self.assertEqual(receipt,receiver.apply('publish',self.job))
        with sqlite3.connect(self.state/'publications.sqlite3') as db:self.assertEqual(db.execute('select count(*) from jobs').fetchone()[0],1)

    def test_changed_pending_after_interruption_blocks_and_keeps_both_versions(self):
        r=self.preserved();self.pending_fixture();before=r.pending();self.interrupted(True)
        (self.checkout/'pages/local.md').write_text('newer human edit')
        with self.assertRaisesRegex(Closed,'TARGET_PENDING_CHANGED'):r.apply('publish',self.job)
        self.assertEqual((self.checkout/'pages/local.md').read_text(),'newer human edit')
        with sqlite3.connect(self.state/'publications.sqlite3') as db:
            self.assertIsNone(db.execute('select receipt from jobs').fetchone()[0]);directory=Path(db.execute('select directory from preservations').fetchone()[0])
        index=next(i for i,f in enumerate(before['files'])if f['path']=='pages/local.md')
        self.assertEqual((directory/('file-'+str(index))).read_text(),'# Unstaged è 🧪\n')

    def test_corrupt_or_incomplete_preservation_fails_closed(self):
        r=self.preserved();self.pending_fixture();self.interrupted(True)
        with sqlite3.connect(self.state/'publications.sqlite3') as db:directory=Path(db.execute('select directory from preservations').fetchone()[0])
        next(directory.glob('file-*')).write_text('corrupt backup')
        with self.assertRaisesRegex(Closed,'TARGET_PRESERVATION_INCOMPLETE'):r.apply('publish',self.job)
        self.assertEqual((self.checkout/'pages/local.md').read_text(),'# Unstaged è 🧪\n')

    def test_pending_limits_and_nonexclusive_custody_still_block(self):
        r=self.preserved();(self.checkout/'scratch.bin').write_bytes(b'123')
        original=Receiver.pending.__globals__['MAX_PENDING_BYTES'];Receiver.pending.__globals__['MAX_PENDING_BYTES']=2
        try:
            with self.assertRaisesRegex(Closed,'TARGET_PENDING_LIMIT'):r.apply('publish',self.job)
        finally:Receiver.pending.__globals__['MAX_PENDING_BYTES']=original
        self.checkout.chmod(0o770)
        with self.assertRaisesRegex(Closed,'TARGET_NOT_EXCLUSIVE'):r.apply('publish',self.job)
        self.assertEqual((self.checkout/'scratch.bin').read_bytes(),b'123');self.assertEqual(r.head(),self.base)

    def test_backup_manifest_budget_is_checked_before_creating_a_partial_snapshot(self):
        r=self.preserved()
        with self.assertRaisesRegex(Closed,'TARGET_PENDING_LIMIT'):r.preserve('oversized',{'files':[],'status':'x'*262144},self.job)
        self.assertFalse((self.state/'pending').exists());self.assertEqual(r.head(),self.base)

    def test_service_umask_keeps_reader_group_without_making_private_state_readable(self):
        self.cfg['preservePending']=True;config=self.root/'receiver.json';config.write_text(json.dumps(self.cfg));config.chmod(0o600)
        previous=os.umask(0o077)
        try:
            module['serve'](config,{'operation':'inspect'})
            probe=self.checkout/'pages/group-readable.md';probe.write_text('group read only')
            self.assertEqual(probe.stat().st_mode&0o777,0o640)
            self.assertEqual((self.state/'writer.lock').stat().st_mode&0o777,0o600)
        finally:os.umask(previous)

    def test_unfinished_git_operation_and_autostash_are_not_bypasses(self):
        r=self.preserved();self.git('-C',str(self.checkout),'config','merge.autoStash','true')
        (self.checkout/'pages/local.md').write_text('local edit')
        (self.checkout/'.git/index.lock').write_text('another Git operation')
        with self.assertRaisesRegex(Closed,'TARGET_GIT_OPERATION_PENDING'):r.apply('publish',self.job)
        (self.checkout/'.git/index.lock').unlink();r.apply('publish',self.job)
        self.assertEqual((self.checkout/'pages/local.md').read_text(),'local edit')
        self.assertEqual(self.git('-C',str(self.checkout),'for-each-ref','--format=%(refname)','refs/stash'),b'')

if __name__=='__main__':unittest.main()
