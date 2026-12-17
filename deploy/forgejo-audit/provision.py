"""One-time root provisioning of an opt-in, repository-bound broker. No Office grants."""
import argparse
import http.client
import json
import os
from pathlib import Path
import pwd
import re
import socket
import stat
import subprocess
import tempfile
import urllib.parse

ROOT = Path('/etc/aop-forgejo-audit')
UNIT = 'aop-forgejo-audit.service'
SOCKET = Path('/run/aop-forgejo-audit/forgejo.sock')


def require(condition):
    if not condition:
        raise ValueError('Unsafe or incomplete audit provisioning')


def source(path):
    require(path.is_absolute() and path.resolve(strict=True) == path)
    info = path.stat()
    require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o077)
    require(0 < info.st_size <= 262144)
    return path.read_bytes()


def provision(config, account):
    require(not ROOT.exists() and not ROOT.is_symlink() and not SOCKET.exists())
    require(account.pw_uid > 0 and account.pw_dir == '/nonexistent' and account.pw_shell == '/usr/sbin/nologin')
    require(set(config) == {'version', 'server', 'repository', 'repositoryId', 'ownersTeamId', 'tokenFile', 'caFile'})
    require(config['version'] == 1 and re.fullmatch(r'[\w.-]+/[\w.-]+', config['repository'], re.ASCII))
    url = urllib.parse.urlsplit(config['server'])
    require(url.scheme == 'https' and url.hostname and url.path == '/' and not
            (url.username or url.password or url.query or url.fragment))
    for k in ('repositoryId', 'ownersTeamId'):
        require(type(config[k]) is int and config[k] > 0)
    files = {'token': source(Path(config['tokenFile'])), 'ca.pem': source(Path(config['caFile']))}
    files['config.json'] = json.dumps(dict(config, tokenFile=str(ROOT/'token'), caFile=str(ROOT/'ca.pem'))).encode()
    with tempfile.TemporaryDirectory(dir=ROOT.parent) as tmp:
        folder = Path(tmp)
        for name, data in files.items():
            dest = folder/name
            dest.write_bytes(data)
            os.chown(dest, account.pw_uid, account.pw_gid)
            dest.chmod(0o400)
        os.chown(folder, 0, account.pw_gid)
        folder.chmod(0o710)
        folder.rename(ROOT)


def verify(config, uid):
    sock = SOCKET.lstat()
    require(stat.S_ISSOCK(sock.st_mode) and sock.st_uid == uid and stat.S_IMODE(sock.st_mode) == 0o660)
    def get(path):
        with socket.socket(socket.AF_UNIX) as s:
            s.settimeout(8)
            s.connect(str(SOCKET))
            s.sendall(f'GET {path} HTTP/1.0\r\nHost: localhost\r\n\r\n'.encode())
            with http.client.HTTPResponse(s) as resp:
                resp.begin()
                require(resp.status == 200)
                return json.loads(resp.read(262144))
    scope = get('/scope')
    require(scope['mode'] == 'repository-metadata-only' and scope['version'] == 1)
    require(all(config[k] == scope[k] for k in ('repositoryId', 'repository', 'server')))
    require(get('/api/v1/user')['is_admin'] is False)
    repo = get('/api/v1/repos/' + config['repository'])
    require(repo['id'] == scope['repositoryId'] and repo['private'] is True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, required=True, help='Root-only JSON, with root-only input files')
    args = parser.parse_args()
    require(os.getuid() == 0)
    unit = Path('/etc/systemd/system')/UNIT
    require(not unit.is_symlink() and unit.read_text().startswith('# Managed by Agent Office Palace boot coordinator\n'))
    account = pwd.getpwnam('aop-audit')
    config = json.loads(source(args.config))
    provision(config, account)
    try:
        subprocess.run(['systemctl', 'start', UNIT], check=True, timeout=30)
        verify(config, account.pw_uid)
    except Exception:
        subprocess.run(['systemctl', 'stop', UNIT], check=True, timeout=30)
        # Only undo the new private directory. Preserve the administrator's input files.
        for name in ('config.json', 'token', 'ca.pem'):
            (ROOT/name).unlink()
        ROOT.rmdir()
        raise
    print(json.dumps({'auditSocket': {'path': str(SOCKET), 'uid': account.pw_uid}}))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        raise SystemExit('Provisioning audit failed: ' + type(exc).__name__) from None
