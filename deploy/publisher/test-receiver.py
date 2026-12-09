"""Linux/non-root integration tests with real Git and SQLite; no external targets."""
from pathlib import Path
import hashlib,json,os,runpy,subprocess,tempfile,unittest,uuid
module=runpy.run_path(str(Path(__file__).with_name('receiver.py')))
Receiver,Closed,canonical,digest=module['Receiver'],module['Closed'],module['canonical'],module['digest']

@unittest.skipIf(os.getuid()==0,'receiver deliberately rejects root; run as dedicated QA UID')
class TargetTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='aop-publisher-');self.root=Path(self.temp.name);self.remote=self.root/'remote.git';self.seed=self.root/'seed';self.checkout=self.root/'checkout';self.state=self.root/'state';self.state.mkdir(mode=0o700)
        self.env=dict(os.environ,GIT_CONFIG_GLOBAL='/dev/null',GIT_CONFIG_NOSYSTEM='1',GIT_AUTHOR_NAME='Synthetic',GIT_AUTHOR_EMAIL='qa@office.invalid',GIT_COMMITTER_NAME='Synthetic',GIT_COMMITTER_EMAIL='qa@office.invalid')
        self.git('init','--bare',str(self.remote));self.git('init','-b','main',str(self.seed));(self.seed/'pages').mkdir();(self.seed/'indexes').mkdir()
        (self.seed/'pages/old.md').write_text('# Old\n');(self.seed/'indexes/Home.md').write_text('# Index\n');(self.seed/'.gitignore').write_text('pages/ignored.md\n')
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

if __name__=='__main__':unittest.main()
