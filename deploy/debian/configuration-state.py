#!/usr/bin/python3
"""Prepare the configuration format before starting a release. Never touches agent state."""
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


def prepare(data, supported):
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
        if version > 1:
            raise ValueError('Database piu recente: nessuna conversione automatica disponibile')
        if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
            raise ValueError('Database configurazione non integro')
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")}
        if tables != {'offices', 'schema_migrations'}:
            raise ValueError('Schema configurazione inatteso: originale conservato')
        if db.execute('SELECT version,name FROM schema_migrations ORDER BY version').fetchall() != [(1, 'offices')]:
            raise ValueError('Registro migrazioni inatteso')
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
    args = parser.parse_args()
    prepare(args.data.resolve(), args.supported)
