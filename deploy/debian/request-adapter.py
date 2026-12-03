"""Explicit opt-in launcher. Never called by installation/update or used to provision credentials."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess


def command(image, socket_dir, port=4620):
    if not re.fullmatch(r'aop-requests:release-[a-f0-9]{40}', image):
        raise ValueError('Invalid adapter image')
    directory = Path(socket_dir)
    if not directory.is_absolute() or directory.is_symlink() or directory.resolve() != directory:
        raise ValueError('Invalid socket directory')
    if not (1024 <= port <= 65535) or ',' in str(directory):
        raise ValueError('Invalid port or mount')
    return ['run', '-d', '--pull=never', '--name', 'aop-request-adapter', '--restart', 'unless-stopped',
            '--read-only', '--cap-drop=ALL', '--security-opt', 'no-new-privileges', '--user', '1000:1000',
            '--memory', '256m', '--memory-swap', '256m', '--cpus', '0.5', '--pids-limit', '64',
            '--publish', f'127.0.0.1:{port}:4620', '--log-driver', 'local',
            '--mount', f'type=bind,src={directory},dst=/run/backend,readonly',
            '--env', 'AOP_REQUEST_BACKEND_SOCKET=/run/backend/requests.sock',
            '--env', 'AOP_REQUEST_HOST=0.0.0.0', image]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--image', required=True)
    parser.add_argument('--socket-dir', required=True)
    parser.add_argument('--port', type=int, default=4620)
    parser.add_argument('--start', action='store_true', help='Explicitly start on an already configured rootless Docker endpoint')
    args = parser.parse_args()
    cmd = command(args.image, args.socket_dir, args.port)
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
    subprocess.run(['docker', *cmd], check=True)


if __name__ == '__main__':
    main()
