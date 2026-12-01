#!/usr/bin/python3
"""Prepare the configuration format before starting a release. Preserves runtime, sessions and credentials."""
import argparse
from contextlib import closing
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import tempfile


def private_dir(directory):
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError('Directory di recupero non valida')


def exclusive(file, data):
    if file.is_symlink():
        raise ValueError('Collegamento inatteso nella configurazione')
    try:
        with file.open('xb') as stream:
            os.chmod(file, 0o600)
            stream.write(data)
    except FileExistsError:
        if file.read_bytes() != data:
            raise ValueError('Copia di recupero gia presente con contenuto diverso')


def export_plan_files(data, db):
    """Schema2 -> schema1: preserve the current plan before removing its central store."""
    offices = db.execute('SELECT id,workspace,wing FROM offices ORDER BY id').fetchall()
    desks = db.execute('SELECT * FROM office_desks ORDER BY office_id,desk_id').fetchall()
    exports = []
    parent = data / 'configuration-backups'
    private_dir(parent)
    for office_id, workspace, wing in offices:
        labels = {}
        for desk, text, color, author, at in db.execute(
                'SELECT desk_id,label_text,label_color,label_by,label_at FROM office_desks WHERE office_id=? AND label_text IS NOT NULL ORDER BY desk_id', (office_id,)):
            labels[desk] = dict(text=text, color=color, by=author, at=at)
        encoded = (json.dumps(dict(wing=wing, labels=labels), ensure_ascii=False, indent=2) + '\n').encode()
        if not office_id or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789-' for c in office_id):
            raise ValueError('Identita ufficio non valida')
        folder = Path(workspace) / '.agent-office'
        if not Path(workspace).is_absolute() or not folder.is_dir() or folder.is_symlink() or folder.resolve() != folder:
            raise ValueError('Workspace non disponibile per conservare la planimetria')
        original = folder / 'floorplan.json'
        copy = parent / 'office-desks' / office_id / hashlib.sha256(encoded).hexdigest()[:24] / 'floorplan.json'
        for directory in [parent / 'office-desks', parent / 'office-desks' / office_id, copy.parent]:
            private_dir(directory)
        exclusive(copy, encoded)
        if original.is_symlink():
            raise ValueError('Planimetria JSON non valida')
        if original.exists() and original.read_bytes() != encoded:
            old = original.read_bytes()
            previous = parent / 'office-desks' / office_id / hashlib.sha256(old).hexdigest()[:24] / 'floorplan.json'
            if previous.is_symlink() or not previous.is_file() or previous.read_bytes() != old:
                raise ValueError('Planimetria JSON inattesa: originale conservato')
        exports.append((original, encoded))
    snapshot = parent / ('office-desks-rollback-' + hashlib.sha256(json.dumps(offices).encode() + repr(desks).encode()).hexdigest()[:24])
    private_dir(snapshot)
    backup_file = snapshot / 'configuration-before.sqlite3'
    if backup_file.is_symlink():
        raise ValueError('Copia database non valida')
    if not backup_file.exists():
        with closing(sqlite3.connect(backup_file)) as backup:
            db.backup(backup)
        os.chmod(backup_file, 0o600)
    db.execute('BEGIN IMMEDIATE')
    try:
        if db.execute('SELECT id,workspace,wing FROM offices ORDER BY id').fetchall() != offices or db.execute('SELECT * FROM office_desks ORDER BY office_id,desk_id').fetchall() != desks:
            raise ValueError('Planimetria cambiata durante il recupero')
        for original, encoded in exports:
            atomic_export(original, encoded)
        db.execute('DROP TABLE office_desks')
        db.execute('ALTER TABLE offices DROP COLUMN plan_revision')
        db.execute('ALTER TABLE offices DROP COLUMN wing')
        db.execute('DELETE FROM schema_migrations WHERE version=2')
        db.execute('PRAGMA user_version=1')
        db.commit()
    except Exception:
        db.rollback()
        raise


def atomic_export(original, encoded):
    temp = None
    try:
        with tempfile.NamedTemporaryFile(dir=original.parent, prefix='.offices-rollback-', delete=False) as stream:
            temp = Path(stream.name)
            os.fchmod(stream.fileno(), 0o600)
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp, original)
        if os.name != 'nt':
            descriptor=os.open(original.parent,os.O_RDONLY|os.O_DIRECTORY)
            try:os.fsync(descriptor)
            finally:os.close(descriptor)
    finally:
        if temp is not None:
            temp.unlink(missing_ok=True)


def recover_agent_writes(db):
    import base64
    source='(SELECT o.*,b.workspace FROM offices o JOIN office_bindings b ON b.office_id=o.id)' if db.execute('PRAGMA user_version').fetchone()[0]>=5 else 'offices'
    for office_id,workspace in db.execute('SELECT id,workspace FROM '+source).fetchall():
        file=Path(workspace)/'.agent-office/workers.json'
        journal=file.with_name('workers.pending.json')
        if not journal.exists():continue
        db.execute('BEGIN IMMEDIATE')
        try:
            if journal.is_symlink() or file.is_symlink():raise ValueError('Registro recupero agenti non valido')
            p=json.loads(journal.read_text())
            if type(p.get('base')) is not int or p['base']<1 or p.get('next')!=p['base']+1:raise ValueError('Registro recupero agenti non valido')
            revision=db.execute('SELECT agents_revision FROM offices WHERE id=?',(office_id,)).fetchone()[0]
            current=file.read_bytes() if file.exists() else None
            previous=base64.b64decode(p['before'],validate=True) if p['before'] is not None else None
            if revision==p['base']:
                if current is not None and hashlib.sha256(current).hexdigest()!=p['after'] and current!=previous:raise ValueError('Stato agenti modificato esternamente')
                if previous is not None:atomic_export(file,previous)
                elif file.exists():file.unlink()
            elif revision!=p['next'] or current is None or hashlib.sha256(current).hexdigest()!=p['after']:
                raise ValueError('Recupero agenti non coerente con il database')
            journal.unlink();db.commit()
        except Exception:
            db.rollback();raise


def export_agent_files(data,db,settings_only=False):
    recover_agent_writes(db)
    offices=db.execute('SELECT id,workspace,agents_revision FROM offices ORDER BY id').fetchall()
    rows=db.execute('SELECT * FROM agents ORDER BY id').fetchall()
    settings=db.execute('SELECT * FROM agent_settings ORDER BY agent_id').fetchall() if settings_only else []
    setting_columns=[r[1] for r in db.execute('PRAGMA table_info(agent_settings)')] if settings_only else []
    by_settings={r[0]:dict(zip(setting_columns,r)) for r in settings}
    if settings_only and set(by_settings)!={r[0] for r in rows}:raise ValueError('Impostazioni agenti non coerenti con il registro SQL')
    exports=[];parent=data/'configuration-backups';private_dir(parent)
    # Field names are read from the immutable schema3 table; private Forgejo credentials are never read.
    columns=[r[1] for r in db.execute('PRAGMA table_info(agents)')]
    records=[dict(zip(columns,r)) for r in rows]
    for office_id,workspace,revision in offices:
        file=Path(workspace)/'.agent-office/workers.json'
        agents=sorted([r for r in records if r['office_id']==office_id],key=lambda r:r['position'])
        if not agents and not file.exists():continue
        if not Path(workspace).is_absolute() or not file.parent.is_dir() or file.parent.resolve()!=file.parent or file.is_symlink():
            raise ValueError('Workspace agenti non disponibile')
        saved=json.loads(file.read_text()) if file.exists() else []
        if not isinstance(saved,list) or any(not isinstance(w,dict) or not isinstance(w.get('id'),str) for w in saved):raise ValueError('Formato agenti non valido')
        by_id={w['id']:w for w in saved}
        if len(by_id)!=len(saved) or set(by_id)!={r['id'] for r in agents}:raise ValueError('Stato agenti non coerente con il registro SQL')
        joined=[]
        for r in agents:
            w=dict(by_id[r['id']],id=r['id'],deskId=r['desk_id'],name=r['name'],kind=r['kind'],createdBy=r['created_by'],createdAt=r['created_at'],assignment=dict(role=r['role'],tenure=r['tenure']))
            if r['owner_id'] is not None:w['owner']=r['owner_id']
            else:w.pop('owner',None)
            if settings_only:
                config=by_settings[r['id']]
                for key in ['provider','model','effort','prompt','color','appearance']:w.pop(key,None)
                for key in ['provider','model','effort','prompt','color']:
                    if config[key] is not None:w[key]=config[key]
                if config['appearance_json'] is not None:w['appearance']=json.loads(config['appearance_json'])
            joined.append(w)
        encoded=(json.dumps(joined,ensure_ascii=False,indent=2)+'\n').encode()
        recovery=parent/'agents'/office_id/hashlib.sha256(encoded).hexdigest()[:24]
        if not office_id or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789-' for c in office_id):raise ValueError('Identita ufficio non valida')
        for folder in [parent/'agents',parent/'agents'/office_id,recovery]:private_dir(folder)
        exclusive(recovery/'workers.json',encoded)
        exports.append((file,encoded))
    recovery=parent/('agents-rollback-'+hashlib.sha256(repr((rows,settings)).encode()).hexdigest()[:24]);private_dir(recovery)
    backup_file=recovery/'configuration-before.sqlite3'
    if backup_file.is_symlink():raise ValueError('Copia database non valida')
    if not backup_file.exists():
        with closing(sqlite3.connect(backup_file)) as backup:db.backup(backup)
        os.chmod(backup_file,0o600)
    db.execute('BEGIN IMMEDIATE')
    try:
        if db.execute('SELECT * FROM agents ORDER BY id').fetchall()!=rows or db.execute('SELECT id,workspace,agents_revision FROM offices ORDER BY id').fetchall()!=offices:
            raise ValueError('Registro agenti cambiato durante il recupero')
        if settings_only and db.execute('SELECT * FROM agent_settings ORDER BY agent_id').fetchall()!=settings:raise ValueError('Impostazioni agenti cambiate durante il recupero')
        for file,encoded in exports:atomic_export(file,encoded)
        if settings_only:
            db.execute('DROP TABLE agent_settings');db.execute('DELETE FROM schema_migrations WHERE version=4');db.execute('PRAGMA user_version=3')
        else:
            db.execute('DROP TABLE agents');db.execute('ALTER TABLE offices DROP COLUMN agents_revision')
            db.execute('DELETE FROM schema_migrations WHERE version=3');db.execute('PRAGMA user_version=2')
        db.commit()
    except Exception:
        db.rollback();raise


def restore_office_bindings(data,db):
    """Schema5 -> schema4: restore the latest bindings, without accessing repositories."""
    expected={'offices':['id','name','palette','position','added_by','added_at','revision','wing','plan_revision','agents_revision'],'office_bindings':['office_id','workspace','repository','forgejo_id','revision']}
    for table,columns in expected.items():
        if [r[1] for r in db.execute('PRAGMA table_info('+table+')')]!=columns:raise ValueError('Colonne personalizzate: recupero interrotto')
    recover_agent_writes(db)
    if db.execute("SELECT name FROM sqlite_schema WHERE tbl_name='offices' AND type IN ('trigger','index') AND sql IS NOT NULL").fetchone():raise ValueError('Elementi SQL personalizzati: recupero interrotto')
    query='SELECT o.id,o.name,b.workspace,b.repository,b.forgejo_id,o.palette,o.position,o.added_by,o.added_at,o.revision,o.wing,o.plan_revision,o.agents_revision FROM offices o JOIN office_bindings b ON b.office_id=o.id ORDER BY o.position'
    rows=db.execute(query).fetchall()
    if len(rows)!=db.execute('SELECT count(*) FROM offices').fetchone()[0] or len(rows)!=db.execute('SELECT count(*) FROM office_bindings').fetchone()[0]:raise ValueError('Collegamenti uffici incompleti')
    parent=data/'configuration-backups';private_dir(parent)
    recovery=parent/('office-bindings-rollback-'+hashlib.sha256(repr(rows).encode()).hexdigest()[:24]);private_dir(recovery)
    backup_file=recovery/'configuration-before.sqlite3'
    if backup_file.is_symlink():raise ValueError('Copia database non valida')
    if not backup_file.exists():
        with closing(sqlite3.connect(backup_file)) as backup:db.backup(backup)
        os.chmod(backup_file,0o600)
    db.execute('PRAGMA foreign_keys=OFF')
    try:
        db.execute('BEGIN IMMEDIATE')
        if db.execute(query).fetchall()!=rows:raise ValueError('Collegamenti cambiati durante il recupero')
        db.execute("""CREATE TABLE offices_restore (
          id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
          workspace TEXT NOT NULL UNIQUE, repository TEXT, forgejo_id INTEGER,
          palette INTEGER NOT NULL CHECK(palette>=0), position INTEGER NOT NULL UNIQUE CHECK(position>=0),
          added_by TEXT NOT NULL, added_at REAL NOT NULL CHECK(added_at>=0), revision INTEGER NOT NULL CHECK(revision>0),
          wing INTEGER NOT NULL DEFAULT 0 CHECK(wing BETWEEN 0 AND 2),
          plan_revision INTEGER NOT NULL DEFAULT 0 CHECK(plan_revision>=0),
          agents_revision INTEGER NOT NULL DEFAULT 0 CHECK(agents_revision>=0)
        ) STRICT""")
        db.execute('INSERT INTO offices_restore '+query)
        db.execute('DROP TABLE office_bindings');db.execute('DROP TABLE offices')
        db.execute('ALTER TABLE offices_restore RENAME TO offices')
        if db.execute('SELECT * FROM offices ORDER BY position').fetchall()!=rows or db.execute('PRAGMA foreign_key_check').fetchall():raise ValueError('Confronto collegamenti recuperati non riuscito')
        db.execute('DELETE FROM schema_migrations WHERE version=5');db.execute('PRAGMA user_version=4');db.commit()
    except Exception:
        db.rollback();raise
    finally:db.execute('PRAGMA foreign_keys=ON')


def export_container_files(data,db):
    """Schema6 -> schema5: export the latest logical recipe, never inspect or restart Docker."""
    columns=[r[1] for r in db.execute('PRAGMA table_info(agent_containers)')]
    if columns!=['agent_id','runtime','template_ref','shared_login','paused','revision']:raise ValueError('Colonne runtime personalizzate: recupero interrotto')
    if db.execute("SELECT name FROM sqlite_schema WHERE tbl_name='agent_containers' AND type IN ('trigger','index') AND sql IS NOT NULL").fetchone():raise ValueError('Elementi runtime personalizzati: recupero interrotto')
    recover_agent_writes(db)
    rows=db.execute('SELECT * FROM agent_containers ORDER BY agent_id').fetchall()
    ids={r[0] for r in db.execute('SELECT id FROM agents')}
    if ids!={r[0] for r in rows}:raise ValueError('Profili runtime incompleti')
    configs={r[0]:dict(zip(columns,r)) for r in rows}
    offices=db.execute('SELECT o.id,b.workspace,o.agents_revision FROM offices o JOIN office_bindings b ON b.office_id=o.id ORDER BY o.position').fetchall()
    parent=data/'configuration-backups';private_dir(parent)
    source_hash=hashlib.sha256('\n'.join(db.iterdump()).encode())
    for office_id,workspace,revision in offices:
        file=Path(workspace)/'.agent-office/workers.json'
        source_hash.update(str(file).encode());source_hash.update(file.read_bytes() if file.exists() else b'')
    recovery=parent/('agent-containers-rollback-'+source_hash.hexdigest()[:24]);private_dir(recovery)
    backup_file=recovery/'configuration-before.sqlite3'
    if backup_file.is_symlink():raise ValueError('Copia database non valida')
    if not backup_file.exists():
        with closing(sqlite3.connect(backup_file)) as backup:db.backup(backup)
        os.chmod(backup_file,0o600)
    exports=[]
    for office_id,workspace,revision in offices:
        file=Path(workspace)/'.agent-office/workers.json'
        agents=[r[0] for r in db.execute('SELECT id FROM agents WHERE office_id=? ORDER BY position',(office_id,))]
        if not agents and not file.exists():continue
        if not Path(workspace).is_absolute() or not file.parent.is_dir() or file.parent.resolve()!=file.parent or file.is_symlink():raise ValueError('Workspace runtime non disponibile')
        saved=json.loads(file.read_text()) if file.exists() else []
        if not isinstance(saved,list) or any(not isinstance(w,dict) or not isinstance(w.get('id'),str) for w in saved):raise ValueError('Formato runtime non valido')
        by_id={w['id']:w for w in saved}
        if len(by_id)!=len(saved) or set(by_id)!=set(agents):raise ValueError('Stato runtime non coerente')
        joined=[]
        for id in agents:
            w=dict(by_id[id]);c=configs[id]
            for key in ['runtime','sharedCodexLogin','paused']:w.pop(key,None)
            if c['runtime']=='docker':
                if c['template_ref']!='codex':raise ValueError('Template runtime sconosciuto')
                w.update(runtime='docker',paused=bool(c['paused']))
                if c['shared_login']:w['sharedCodexLogin']=True
            elif c['runtime']!='host' or c['template_ref'] is not None or c['shared_login'] or c['paused']:raise ValueError('Profilo runtime non valido')
            joined.append(w)
        encoded=(json.dumps(joined,ensure_ascii=False,indent=2)+'\n').encode()
        original=file.read_bytes() if file.exists() else b'[]'
        folder=recovery/office_id
        if not office_id or any(c not in 'abcdefghijklmnopqrstuvwxyz0123456789-' for c in office_id):raise ValueError('Identita ufficio non valida')
        private_dir(folder);exclusive(folder/'workers-before.json',original);exclusive(folder/'workers-export.json',encoded)
        exports.append((file,original,encoded))
    db.execute('BEGIN IMMEDIATE')
    try:
        if db.execute('SELECT * FROM agent_containers ORDER BY agent_id').fetchall()!=rows:raise ValueError('Profili runtime cambiati durante il recupero')
        if db.execute('SELECT o.id,b.workspace,o.agents_revision FROM offices o JOIN office_bindings b ON b.office_id=o.id ORDER BY o.position').fetchall()!=offices:raise ValueError('Piani cambiati durante il recupero')
        for file,original,encoded in exports:
            if file.read_bytes()!=original:raise ValueError('Stato runtime modificato esternamente')
            atomic_export(file,encoded)
        db.execute('DROP TABLE agent_containers');db.execute('DELETE FROM schema_migrations WHERE version=6');db.execute('PRAGMA user_version=5');db.commit()
    except Exception:
        db.rollback();raise


FORGE_COLUMNS=['agent_id','issuer','login','user_id','team_id','token_id','repository','repository_id','role','tenure','status','error','credential_ref','revision']
FORGE_FIELDS=['issuer','login','userId','teamId','tokenId','repository','repositoryId','role','tenure','status','error']


def forge_directory(runtime):
    if runtime is None:raise ValueError('Runtime Forgejo richiesto per il recupero')
    directory=Path(runtime)/'forgejo-identities'
    if not directory.is_absolute() or not directory.is_dir() or directory.resolve()!=directory:raise ValueError('Archivio credenziali Forgejo non disponibile')
    return directory


def recover_forge_writes(db,runtime):
    if runtime is None:
        if db.execute('SELECT count(*) FROM agent_forgejo_bindings').fetchone()[0]:raise ValueError('Runtime Forgejo richiesto per il recupero')
        return
    if not (Path(runtime)/'forgejo-identities').exists() and not db.execute('SELECT count(*) FROM agent_forgejo_bindings').fetchone()[0]:return
    directory=forge_directory(runtime)
    import base64,re
    for pending in sorted(directory.glob('*.pending.json')):
        if not re.fullmatch('[a-f0-9]{12}[.]pending[.]json',pending.name):raise ValueError('Journal Forgejo non valido')
        if pending.is_symlink():raise ValueError('Journal Forgejo non valido')
        id=pending.name[:12];file=directory/(id+'.json')
        db.execute('BEGIN IMMEDIATE')
        try:
            record=json.loads(pending.read_text());base=record.get('base');next=record.get('next');before=record.get('before');after=record.get('after')
            if record.get('database')!=str(Path(db.execute('PRAGMA database_list').fetchone()[2]).resolve()):raise ValueError('Journal Forgejo associato a un altra installazione')
            if type(base) is not int or base<0 or next!=base+1 or (before is not None and not isinstance(before,str)) or not isinstance(after,str) or not re.fullmatch('[a-f0-9]{64}',after):raise ValueError('Journal Forgejo non valido')
            row=db.execute('SELECT revision FROM agent_forgejo_bindings WHERE agent_id=?',(id,)).fetchone();revision=row[0] if row else 0
            if file.is_symlink():raise ValueError('Credenziale Forgejo non valida')
            current=file.read_bytes() if file.exists() else None;original=base64.b64decode(before) if before is not None else None
            if revision==base:
                if current is not None and hashlib.sha256(current).hexdigest()!=after and current!=original:raise ValueError('Credenziale Forgejo modificata esternamente')
                if original is not None:atomic_export(file,original)
                elif current is not None:file.unlink()
            elif revision!=next or current is None or hashlib.sha256(current).hexdigest()!=after:raise ValueError('Recupero Forgejo non coerente')
            pending.unlink();db.commit()
        except Exception:db.rollback();raise


def export_forge_files(data,db,runtime):
    if [r[1] for r in db.execute('PRAGMA table_info(agent_forgejo_bindings)')]!=FORGE_COLUMNS:raise ValueError('Colonne Forgejo personalizzate: recupero interrotto')
    if db.execute("SELECT name FROM sqlite_schema WHERE tbl_name='agent_forgejo_bindings' AND type IN ('trigger','index') AND sql IS NOT NULL").fetchone():raise ValueError('Elementi Forgejo personalizzati: recupero interrotto')
    recover_forge_writes(db,runtime)
    rows=db.execute('SELECT * FROM agent_forgejo_bindings ORDER BY agent_id').fetchall()
    parents=dict(db.execute('SELECT id,office_id FROM agents'))
    if any(r[0] not in parents for r in rows):raise ValueError('Collegamenti Forgejo orfani')
    directory=forge_directory(runtime) if rows else None
    sources=[];snapshot_hash=hashlib.sha256('\n'.join(db.iterdump()).encode())
    import re
    for record in rows:
        row=dict(zip(FORGE_COLUMNS,record));id=row['agent_id']
        if not re.fullmatch('[a-f0-9]{12}',id) or row['credential_ref']!=id+'.json':raise ValueError('Riferimento Forgejo non valido')
        file=directory/row['credential_ref']
        if file.is_symlink() or not file.is_file():raise ValueError('Credenziale Forgejo non disponibile')
        original=file.read_bytes();secret=json.loads(original)
        if not isinstance(secret,dict) or secret.get('id')!=id or not isinstance(secret.get('password'),str) or ('secret' in secret and not isinstance(secret['secret'],str)):raise ValueError('Credenziale Forgejo non valida')
        for field in FORGE_FIELDS:secret.pop(field,None)
        secret.pop('revision',None);secret.update(id=id,floor=parents[id])
        for column,field in zip(FORGE_COLUMNS[1:12],FORGE_FIELDS):
            if row[column] is not None:secret[field]=row[column]
        if row['status']=='ready' and (not secret.get('password') or not secret.get('secret')):raise ValueError('Collegamento Forgejo incompleto')
        encoded=(json.dumps(secret,ensure_ascii=False,indent=2)+'\n').encode();sources.append((file,original,encoded))
        snapshot_hash.update(str(file).encode());snapshot_hash.update(original)
    parent=data/'configuration-backups';private_dir(parent);recovery=parent/('agent-forgejo-bindings-rollback-'+snapshot_hash.hexdigest()[:24]);private_dir(recovery)
    backup_file=recovery/'configuration-before.sqlite3'
    if backup_file.is_symlink():raise ValueError('Copia database non valida')
    if not backup_file.exists():
        with closing(sqlite3.connect(backup_file)) as backup:db.backup(backup)
        os.chmod(backup_file,0o600)
    for file,original,encoded in sources:
        folder=recovery/file.stem;private_dir(folder);exclusive(folder/'identity-before.json',original);exclusive(folder/'identity-export.json',encoded)
    db.execute('BEGIN IMMEDIATE')
    try:
        if db.execute('SELECT * FROM agent_forgejo_bindings ORDER BY agent_id').fetchall()!=rows or dict(db.execute('SELECT id,office_id FROM agents'))!=parents:raise ValueError('Collegamenti Forgejo cambiati durante il recupero')
        for file,original,encoded in sources:
            if file.read_bytes()!=original:raise ValueError('Credenziale Forgejo modificata esternamente')
            atomic_export(file,encoded)
        db.execute('DROP TABLE agent_forgejo_bindings');db.execute('DELETE FROM schema_migrations WHERE version=7');db.execute('PRAGMA user_version=6');db.commit()
    except Exception:db.rollback();raise


def prepare(data, supported, runtime=None):
    if type(supported) is not int or not 0 <= supported <= 2147483647:
        raise ValueError('Versione configurazione non supportata')
    db_file = data / 'configuration.sqlite3'
    if not db_file.exists():
        return
    if db_file.is_symlink() or not db_file.is_file():
        raise ValueError('Database configurazione non valido')
    db = sqlite3.connect(db_file.as_uri() + '?mode=rw', uri=True, timeout=5)
    try:
        version = db.execute('PRAGMA user_version').fetchone()[0]
        if version <= supported:
            return
        if version > 7:
            raise ValueError('Database piu recente: nessuna conversione automatica disponibile')
        if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
            raise ValueError('Database configurazione non integro')
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        expected = {'offices', 'schema_migrations'} | ({'office_desks'} if version >= 2 else set()) | ({'agents'} if version>=3 else set()) | ({'agent_settings'} if version>=4 else set()) | ({'office_bindings'} if version>=5 else set()) | ({'agent_containers'} if version>=6 else set()) | ({'agent_forgejo_bindings'} if version==7 else set())
        if tables != expected:
            raise ValueError('Schema configurazione inatteso: originale conservato')
        ledger = [(1, 'offices')] + ([(2, 'office_desks')] if version >= 2 else []) + ([(3,'agents')] if version>=3 else []) + ([(4,'agent_settings')] if version>=4 else []) + ([(5,'office_bindings')] if version>=5 else []) + ([(6,'agent_containers')] if version>=6 else []) + ([(7,'agent_forgejo_bindings')] if version==7 else [])
        if db.execute('SELECT version,name FROM schema_migrations ORDER BY version').fetchall() != ledger:
            raise ValueError('Registro migrazioni inatteso')
        if version==7:
            export_forge_files(data,db,runtime)
            if supported==6:return
            version=6
        if version==6:
            export_container_files(data,db)
            if supported==5:return
            version=5
        if version==5:
            restore_office_bindings(data,db)
            if supported==4:return
            version=4
        if version==4:
            export_agent_files(data,db,settings_only=True)
            if supported==3:return
            version=3
        if version==3:
            export_agent_files(data,db)
            if supported==2:return
            version=2
        if version == 2 and supported == 1:
            export_plan_files(data, db)
            return
        query = 'SELECT id,name,workspace,repository,forgejo_id,palette,added_by,added_at FROM offices ORDER BY position'
        saved = db.execute(query).fetchall()
        result = []
        for r in saved:
            row = dict(id=r[0], name=r[1], dir=r[2], palette=r[5], addedBy=r[6], addedAt=r[7])
            if r[3] is not None:
                row['repo'] = r[3]
            if r[4] is not None:
                row['forgejoId'] = r[4]
            result.append(row)
        encoded = (json.dumps(result, ensure_ascii=False, indent=2) + '\n').encode()
        parent = data / 'configuration-backups'
        private_dir(parent)
        recovery = parent / ('offices-v0-' + hashlib.sha256(encoded).hexdigest()[:24])
        private_dir(recovery)
        exclusive(recovery / 'floors.json', encoded)
        snapshot = recovery / 'configuration-before-rollback.sqlite3'
        if snapshot.is_symlink():
            raise ValueError('Copia database non valida')
        if not snapshot.exists():
            with closing(sqlite3.connect(snapshot)) as backup:
                db.backup(backup)
            os.chmod(snapshot, 0o600)
        original = data / 'floors.json'
        if original.is_symlink():
            raise ValueError('Registro JSON non valido')
        if original.exists() and original.read_bytes() != encoded:
            old = original.read_bytes()
            copy = parent / ('offices-v0-' + hashlib.sha256(old).hexdigest()[:24]) / 'floors.json'
            if not copy.is_file() or copy.is_symlink() or copy.read_bytes() != old:
                raise ValueError('JSON inatteso: conversione interrotta senza sovrascriverlo')
        if version == 2:
            export_plan_files(data, db)
        db.execute('BEGIN IMMEDIATE')
        if db.execute(query).fetchall() != saved:
            raise ValueError('Registro cambiato durante il recupero')
        temp = None
        try:
            with tempfile.NamedTemporaryFile(dir=data, prefix='.offices-rollback-', delete=False) as stream:
                temp = Path(stream.name)
                os.fchmod(stream.fileno(), 0o600)
                stream.write(encoded)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temp, original)
            db.execute('DROP TABLE offices')
            db.execute('DELETE FROM schema_migrations WHERE version=1')
            db.execute('PRAGMA user_version=0')
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally:
            if temp is not None:
                temp.unlink(missing_ok=True)
    finally:
        db.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('data', type=Path)
    parser.add_argument('supported', type=int)
    parser.add_argument('--runtime',type=Path,default=Path(os.environ['AGENT_OFFICE_CODEX_RUNTIME']) if os.environ.get('AGENT_OFFICE_CODEX_RUNTIME') else None)
    args = parser.parse_args()
    prepare(args.data.resolve(), args.supported,args.runtime)
