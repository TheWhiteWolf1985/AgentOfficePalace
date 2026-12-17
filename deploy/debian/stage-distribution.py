"""Copy the complete first-party Linux helper set with portable line endings."""
import argparse
import hashlib
from pathlib import Path

FILES = {
    **{name: 'deploy/debian/' + name for name in (
        'agent-office-release.py', 'office-updates.py', 'git-scratch.py',
        'office-tunnel.py', 'configuration-state.py', 'agent-office-proxy.py',
        'office-forgejo.py', 'register-reader.mjs', 'office-mcp-access.py',
        'request-adapter.py', 'request-state.py', 'office-health.py')},
    'publisher/receiver.py': 'deploy/publisher/receiver.py',
    'publisher/validate-wiki.py': 'deploy/publisher/validate-wiki.py',
    'forgejo-audit/server.py': 'deploy/forgejo-audit/server.py',
    'forgejo-audit/provision.py': 'deploy/forgejo-audit/provision.py',
}
EXECUTABLE = {'agent-office-release.py', 'agent-office-proxy.py'}
LAUNCHER_MODES = {
    **{'bin/' + name: 0o755 for name in (
        'agent-office.js', 'office-queue.js', 'office-workers.js',
        'office-resume-delivery.mjs')},
    'bin/office-request-renew.mjs': 0o644,  # Deliberately invoked through Node.
    **{'distribution/' + name: 0o755 for name in EXECUTABLE},
}


def normalize_launchers(package):
    """Normalize first-party script bytes, preserving logic and intended modes."""
    changes = {}
    for path in sorted(package.rglob('*')):
        if path.is_symlink() or not path.is_file():
            continue
        name = path.relative_to(package).as_posix()
        with path.open('rb') as stream:
            head = stream.read(256)
            if not head.startswith(b'#!') and not name.endswith('.sh'):
                continue
            raw = head + stream.read()
        if not name.startswith(('bin/', 'distribution/')):
            if b'\r\n' in raw:
                raise ValueError('Third-party launcher requires review: ' + name)
            continue
        normalized = raw.replace(b'\r\n', b'\n')
        normalized.decode('utf-8')
        if not normalized.startswith(b'#!') or b'\x00' in normalized or b'\r' in normalized:
            raise ValueError('Invalid first-party launcher: ' + name)
        if name in LAUNCHER_MODES and path.stat().st_mode & 0o777 != LAUNCHER_MODES[name]:
            raise ValueError('Unexpected launcher mode: ' + name)
        if raw != normalized:
            path.write_bytes(normalized)
            changes[name] = {'before': hashlib.sha256(raw).hexdigest(),
                             'after': hashlib.sha256(normalized).hexdigest(),
                             'crlfRemoved': raw.count(b'\r\n')}
    return changes


def stage(package, source):
    package, source = Path(package), Path(source)
    if not package.is_dir() or package.is_symlink() or package.resolve() != package:
        raise ValueError('A real absolute staging directory is required')
    directory = package / 'distribution'
    if not directory.is_dir() or directory.is_symlink():
        raise ValueError('Distribution staging directory is required')
    result = {}
    for name, origin in FILES.items():
        original, target = source / origin, directory / name
        if original.is_symlink() or not original.is_file():
            raise ValueError('Missing first-party helper: ' + origin)
        if target.is_symlink() or target.parent.resolve() != target.parent:
            raise ValueError('Redirected helper destination')
        raw = original.read_bytes().replace(b'\r\n', b'\n')
        raw.decode('utf-8')
        if b'\x00' in raw or b'\r' in raw:
            raise ValueError('Unexpected helper encoding: ' + origin)
        if name.endswith('.py'):
            compile(raw, origin, 'exec')
        if name in EXECUTABLE and not raw.startswith(b'#!/usr/bin/python3\n'):
            raise ValueError('Invalid Linux interpreter: ' + origin)
        target.parent.mkdir(exist_ok=True)
        target.write_bytes(raw)
        target.chmod(0o755 if name in EXECUTABLE else 0o644)
        result[name] = hashlib.sha256(raw).hexdigest()
    normalize_launchers(package)
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    parser.add_argument('--source', type=Path, default=Path(__file__).resolve().parents[2])
    args = parser.parse_args()
    print('Linux distribution helpers:', len(stage(args.package, args.source)))
