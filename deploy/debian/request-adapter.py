"""Explicit opt-in launcher and update of an already enabled adapter. Never provisions credentials."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import time


def command(image, socket_dir, port=4620, name="aop-request-adapter"):
    if not re.fullmatch(r'aop-requests:release-[a-f0-9]{40}', image):
        raise ValueError('Invalid adapter image')
    directory = Path(socket_dir)
    if not directory.is_absolute() or directory.is_symlink() or directory.resolve() != directory:
        raise ValueError('Invalid socket directory')
    if not (1024 <= port <= 65535) or ',' in str(directory):
        raise ValueError('Invalid port or mount')
    if not re.fullmatch(r'aop-request-adapter(?:-qa-[a-z0-9]+)?', name):
        raise ValueError('Invalid adapter name')
    return ['run', '-d', '--pull=never', '--name', name, '--label', 'io.agentoffice.requests=1', '--restart', 'unless-stopped',
            '--read-only', '--cap-drop=ALL', '--security-opt', 'no-new-privileges', '--user', '1000:1000',
            '--memory', '256m', '--memory-swap', '256m', '--cpus', '0.5', '--pids-limit', '64',
            '--publish', f'127.0.0.1:{port}:4620', '--log-driver', 'local',
            '--mount', f'type=bind,src={directory},dst=/run/backend,readonly',
            '--env', 'AOP_REQUEST_BACKEND_SOCKET=/run/backend/requests.sock',
            '--env', 'AOP_REQUEST_HOST=0.0.0.0', image]


def atomic(file, value):
    temporary = file.with_suffix('.tmp')
    with temporary.open('w') as stream:
        os.fchmod(stream.fileno(), 0o600)
        json.dump(value, stream)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, file)
    descriptor = os.open(file.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def inspect(name):
    # A failed inspect is not evidence that a container is absent: the daemon may
    # be unavailable. A successful, exact-name inventory establishes absence
    # without interpreting Docker's localized error messages.
    result = subprocess.run(['docker', 'ps', '--all', '--no-trunc', '--filter',
                             'name=^/' + re.escape(name) + '$', '--format', '{{.ID}}'],
                            capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError('Adapter Docker inventory unavailable')
    ids = result.stdout.splitlines()
    if not ids:
        return None
    if len(ids) != 1 or not re.fullmatch('[a-f0-9]{64}', ids[0]):
        raise ValueError('Invalid adapter Docker inventory')
    result = subprocess.run(['docker', 'inspect', '--type', 'container', ids[0]],
                            capture_output=True, text=True)
    if result.returncode:
        # A removal between inventory and inspect is uncertain too. In either
        # case leave the current state/journal untouched so a retry is safe.
        raise RuntimeError('Adapter Docker inspection unavailable')
    rows = json.loads(result.stdout)
    if (len(rows) != 1 or rows[0].get('Id') != ids[0]
            or rows[0]['Config'].get('Labels', {}).get('io.agentoffice.requests') != '1'):
        raise ValueError('Unowned adapter container')
    return rows[0]


def healthy(name):
    for _ in range(35):
        current = inspect(name)
        if not current or not current['State']['Running']:
            return False
        if current['State'].get('Health', {}).get('Status') == 'healthy':
            return True
        time.sleep(1)
    return False


def switch(state_dir, target=None, initial=None):
    import fcntl
    state_dir = Path(state_dir)
    if not state_dir.is_absolute() or state_dir.resolve() != state_dir:
        raise ValueError('Invalid adapter state directory')
    state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    lock = state_dir / 'lock'
    if lock.is_symlink():
        raise ValueError('Invalid adapter lock')
    with lock.open('a') as stream:
        os.fchmod(stream.fileno(), 0o600)
        fcntl.flock(stream, fcntl.LOCK_EX)
        return switch_locked(state_dir, target, initial)


def switch_locked(state_dir, target=None, initial=None):
    """Only adapter transport rolls back. The operational ledger is never rewound."""
    state_dir = Path(state_dir)
    if not state_dir.is_absolute() or state_dir.resolve() != state_dir:
        raise ValueError('Invalid adapter state directory')
    state_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    if state_dir.resolve() != state_dir or state_dir.is_symlink() or state_dir.stat().st_mode & 0o077:
        raise ValueError('Invalid adapter state directory')
    file, journal = state_dir / 'state.json', state_dir / 'pending.json'
    if file.is_symlink() or journal.is_symlink():
        raise ValueError('Invalid adapter state')
    previous = json.loads(file.read_text()) if file.exists() else None
    if journal.exists():
        previous = json.loads(journal.read_text()).get('previous')
    state = previous or initial
    if not state:
        raise ValueError('Adapter is not enabled')
    name = state.get('name', 'aop-request-adapter')
    command(state['image'], state['socket_dir'], state['port'], name)
    backup = name + '-previous'
    def restore():
        pending = json.loads(journal.read_text())
        if pending.get('name') != name or pending.get('previous') != previous:
            raise ValueError('Adapter recovery identity mismatch')
        current = inspect(name)
        if previous:
            if current and current['Id'] == pending.get('old_id'):
                subprocess.run(['docker', 'start', name], check=True, stdout=subprocess.DEVNULL)
                if not healthy(name):
                    raise RuntimeError('Previous adapter not healthy')
                atomic(file, previous)
                journal.unlink()
                return
            old = inspect(backup)
            if not old or old['Id'] != pending.get('old_id'):
                raise ValueError('Previous adapter identity missing')
        if current:
            subprocess.run(['docker', 'rm', '-f', name], check=True, stdout=subprocess.DEVNULL)
        if previous:
            subprocess.run(['docker', 'rename', backup, name], check=True)
            subprocess.run(['docker', 'start', name], check=True, stdout=subprocess.DEVNULL)
            if not healthy(name):
                raise RuntimeError('Previous adapter not healthy')
            atomic(file, previous)
        else:
            file.unlink(missing_ok=True)
        journal.unlink()
    if journal.exists():
        restore()
    image = target or state['image']
    cmd = command(image, state['socket_dir'], state['port'], name)
    old = inspect(name)
    obsolete = inspect(backup)
    if previous and not old:
        # Never replace a known enabled adapter with an unverifiable old_id.
        # In particular, do not persist a recovery journal that cannot identify
        # the previous container when Docker becomes available again.
        raise ValueError('Enabled adapter container missing: reconcile before update')
    if obsolete and previous and obsolete['Id'] == previous.get('previous_container'):
        subprocess.run(['docker', 'rm', backup], check=True, stdout=subprocess.DEVNULL)
    if previous and old and old['Config']['Image'] == image and healthy(name):
        return
    if old and (not previous or old['Config']['Image'] != previous['image']):
        raise ValueError('Adapter differs from its enabled state')
    if inspect(backup):
        raise ValueError('Unreconciled previous adapter')
    atomic(journal, dict(name=name, previous=previous, old_id=old['Id'] if old else None))
    try:
        if old:
            subprocess.run(['docker', 'stop', '--time=10', name], check=True, stdout=subprocess.DEVNULL)
            subprocess.run(['docker', 'rename', name, backup], check=True)
        subprocess.run(['docker', *cmd], check=True, stdout=subprocess.DEVNULL)
        if not healthy(name):
            raise RuntimeError('New adapter not healthy')
        next_state = {**state, 'image': image, 'previous_image': previous['image'] if previous else None,
                      'previous_container': old['Id'] if old else None}
        atomic(file, next_state)
    except BaseException:
        restore()
        raise
    # Recovery is complete before removing the old, task-owned container.
    journal.unlink()
    if old:
        subprocess.run(['docker', 'rm', backup], check=True, stdout=subprocess.DEVNULL)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image')
    parser.add_argument('--socket-dir')
    parser.add_argument('--port', type=int, default=4620)
    parser.add_argument('--start', action='store_true', help='Explicitly start on an already configured rootless Docker endpoint')
    parser.add_argument('--sync', type=Path, help='Synchronize an already enabled adapter to a release manifest')
    parser.add_argument('--state-dir', type=Path, default=Path.home() / '.local/state/agent-office-requests')
    parser.add_argument('--name', default='aop-request-adapter')
    args = parser.parse_args()
    if args.sync:
        if args.start or args.image or args.socket_dir:
            parser.error('Sync cannot enable or reconfigure an adapter')
        if not (args.state_dir / 'state.json').is_file():
            return  # Updating a clean installation never opts in.
        if os.getuid() == 0:
            raise ValueError('Use the dedicated rootless service user')
        security = subprocess.check_output(['docker', 'info', '--format', '{{json .SecurityOptions}}'], text=True)
        if '"name=rootless"' not in security:
            raise ValueError('Rootless Docker required')
        manifest = json.loads(args.sync.read_text())
        switch(args.state_dir, manifest['requestAdapterTag'])
        return
    if not args.image or not args.socket_dir:
        parser.error('Image and socket directory required')
    cmd = command(args.image, args.socket_dir, args.port, args.name)
    if not args.start:
        print(json.dumps(cmd))
        return
    directory = Path(args.socket_dir)
    if not directory.is_dir() or not (directory / 'requests.sock').is_socket():
        raise ValueError('Backend socket not ready')
    if any(p.name != 'requests.sock' for p in directory.iterdir()):
        raise ValueError('Socket directory must contain no other data')
    if os.getuid() == 0:
        raise ValueError('Use the dedicated rootless service user')
    security = subprocess.check_output(['docker', 'info', '--format', '{{json .SecurityOptions}}'], text=True)
    if '"name=rootless"' not in security:
        raise ValueError('Rootless Docker required')
    switch(args.state_dir, initial=dict(image=args.image, socket_dir=args.socket_dir, port=args.port, name=args.name))


if __name__ == '__main__':
    main()
