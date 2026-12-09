"""Private operational-state preflight and consistent backup. Never rewinds tracker effects."""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import uuid


def prepare(data, target, controlled=False, backup=True):
    metadata = json.loads((target / 'package.json').read_text())
    file = data / 'requests/operations.sqlite3'
    if not file.exists():
        return None
    if file.is_symlink() or file.resolve() != file or not file.is_file():
        raise ValueError('Registro incarichi non valido')
    supported = metadata.get('agentOfficeOperationalSchema', 0)
    if type(supported) is not int or supported < 1 or metadata.get('agentOfficeRequestContract') != 1:
        raise ValueError('La release non supporta il registro incarichi: downgrade bloccato')
    if controlled and metadata.get('agentOfficeControlledRequests') is not True:
        raise ValueError('La release non supporta gli incarichi controllati: downgrade bloccato')
    with closing(sqlite3.connect(file.as_uri() + '?mode=ro', uri=True)) as db:
        version = db.execute('pragma user_version').fetchone()[0]
        if not (version == supported or version == 1 and supported == 2) or db.execute('pragma quick_check').fetchall() != [('ok',)]:
            raise ValueError('Schema o integrita del registro incarichi non compatibili')
        if db.execute("select id from effects where state in ('started','uncertain') limit 1").fetchone():
            raise ValueError('Riconciliare gli effetti incerti prima di aggiornare o ripristinare')
        if not backup:
            return None
        folder = file.parent / 'backups'
        folder.mkdir(mode=0o700, exist_ok=True)
        if folder.is_symlink() or folder.resolve() != folder or folder.stat().st_mode & 0o077:
            raise ValueError('Cartella recupero incarichi non valida')
        destination = folder / ('operations-' + str(uuid.uuid4()) + '.sqlite3')
        with destination.open('xb') as stream:
            os.fchmod(stream.fileno(), 0o600)
        with closing(sqlite3.connect(destination)) as copy:
            db.backup(copy)
            if copy.execute('pragma quick_check').fetchall() != [('ok',)]:
                raise ValueError('Backup incarichi non verificato')
        return destination


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('data', type=Path)
    parser.add_argument('target', type=Path)
    parser.add_argument('--controlled', action='store_true')
    parser.add_argument('--check-only', action='store_true')
    args = parser.parse_args()
    destination = prepare(args.data.resolve(), args.target.resolve(), args.controlled, backup=not args.check_only)
    if destination:
        print('Backup del registro incarichi verificato')
