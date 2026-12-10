"""Validate actual tar members, including vendor shebangs and shell helpers."""
import argparse
import json
from pathlib import PurePosixPath
import tarfile

MODES = {
    **{'bin/' + name: 0o755 for name in (
        'agent-office.js', 'office-queue.js', 'office-workers.js',
        'office-resume-delivery.mjs')},
    'bin/office-request-renew.mjs': 0o644,
    'distribution/agent-office-release.py': 0o755,
    'distribution/agent-office-proxy.py': 0o755,
}


def check(archive):
    found, seen, files = [], set(), 0
    with tarfile.open(archive) as tar:
        for member in tar:
            name = PurePosixPath(member.name).as_posix()
            if name.startswith('/') or '..' in PurePosixPath(name).parts:
                raise ValueError('Unsafe archive member')
            if name in seen:
                raise ValueError('Duplicate archive member: ' + name)
            seen.add(name)
            if name in MODES and (not member.isfile() or member.mode & 0o777 != MODES[name]):
                raise ValueError('Unexpected launcher mode/type: ' + name)
            if not member.isfile():
                continue
            files += 1
            stream = tar.extractfile(member)
            head = stream.read(256)
            script = head.startswith(b'#!')
            first_party = name.startswith(('bin/', 'distribution/'))
            if name.endswith('.sh') and not script:
                raise ValueError('Shell helper missing shebang: ' + name)
            if name in MODES and not script:
                raise ValueError('Launcher missing shebang: ' + name)
            if (first_party and member.mode & 0o111 and
                    name.endswith(('.py', '.js', '.mjs')) and not script):
                raise ValueError('Executable script missing shebang: ' + name)
            if not script:
                continue
            raw = head + stream.read()
            raw.decode('utf-8')
            first = raw.split(b'\n', 1)[0]
            if b'\r\n' in raw or b'\r' in first or b'\x00' in raw or b'\n' not in raw:
                raise ValueError('Nonportable launcher bytes: ' + name)
            found.append({'path': name, 'mode': oct(member.mode & 0o777),
                          'bytes': len(raw), 'shebang': first.decode('utf-8')})
    missing = set(MODES) - seen
    if missing:
        raise ValueError('Missing launchers: ' + ', '.join(sorted(missing)))
    return {'passed': True, 'regularFilesInspected': files,
            'shebangs': found, 'crlfShebangs': 0}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive')
    print(json.dumps(check(parser.parse_args().archive), indent=2))
