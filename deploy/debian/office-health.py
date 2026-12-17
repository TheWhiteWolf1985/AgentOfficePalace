"""Managed Debian boot phases. No credentials in arguments, probes or journals."""
import base64
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import socket
import sqlite3
import ssl
import stat
import subprocess
import sys
import tempfile
import time
from contextlib import closing

HOME = Path('/var/lib/agent-office-palace')
APP = Path('/opt/agent-office-palace/current')
ETC = Path('/etc/agent-office-release')
UNIT = Path('/etc/systemd/system')
SERVICE = 'agent-office-palace.service'
CLI = Path('/usr/local/sbin/agent-office-health')
BOOT = Path('/run/agent-office-boot')
BLOCK = BOOT / 'wait-plugins'
USER = 'agentoffice'
AUDITOR = 'aop-audit'
AUDIT_UNIT = 'aop-forgejo-audit.service'
AUDIT_ETC = Path('/etc/aop-forgejo-audit')
AUDIT_SOCKET = Path('/run/aop-forgejo-audit/forgejo.sock')
DATA = HOME / 'office/.agent-office'
ADAPTER = HOME / '.local/state/agent-office-requests/state.json'
PLUGINS = HOME / 'codex-runtime/plugin-skills'
LABEL = hashlib.sha256(str(PLUGINS).encode()).hexdigest()[:24]
PAUSE, RETRY, LIMIT = 20, 5, 120


def cmd(*args, timeout=5):
    return subprocess.check_output(args, text=True, timeout=timeout, stderr=subprocess.DEVNULL).strip()


def require(value):
    if not value:
        raise ValueError('check failed')


def local_ip():
    return str(ipaddress.IPv4Address(json.loads(cmd('ip', '-j', '-4', 'route', 'get', '192.0.2.1'))[0]['prefsrc']))


def get(conn, route, headers=None, body=None):
    with closing(conn):
        conn.request('POST' if body else 'GET', route, body, headers or {})
        response = conn.getresponse()
        require(response.status == 200)
        return response.read(2 ** 20)


class UnixHTTP(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.settimeout(3)
        self.sock.connect(self.host)


def unix(path):
    # HTTPConnection lowercases host names. Unix socket paths are case sensitive.
    conn = UnixHTTP('localhost')
    conn.host = str(path)
    return conn


def local(port, route):
    return get(http.client.HTTPConnection('127.0.0.1', port, timeout=3), route)


def https(port, route):
    ctx = ssl.create_default_context(cafile='/etc/agent-office-proxy/ca.crt')
    return get(http.client.HTTPSConnection(local_ip(), port, context=ctx, timeout=3), route)


def docker(*args, timeout=5):
    require(os.getuid() == pwd.getpwnam(USER).pw_uid)
    return cmd('docker', '--host', f'unix:///run/user/{os.getuid()}/aop-docker.sock', *args, timeout=timeout)


def owned(adapter):
    if adapter:
        state = json.loads(ADAPTER.read_text())
        name = state['name']
        require(name == 'aop-request-adapter')
        label, value = 'io.agentoffice.requests', '1'
    else:
        name = 'aop-plugins-' + LABEL
        label, value = 'io.agentoffice.plugins', LABEL
    info = json.loads(docker('inspect', '--type', 'container', name))[0]
    require(info['Config']['Labels'][label] == value and info['Name'] == '/' + name)
    return info


def change_container(adapter, start):
    info = owned(adapter)
    if start:
        require(adapter and info['Config']['Image'] == json.loads(ADAPTER.read_text())['image'])
        if not info['State']['Running']:
            docker('start', info['Id'], timeout=20)
    elif info['State']['Running']:
        # A manual stop suppresses Docker's unless-stopped restart at next boot.
        docker('stop', '--time=12', info['Id'], timeout=20)


def check_db(file):
    with closing(sqlite3.connect(file.as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
        require(db.execute('PRAGMA quick_check').fetchall() == [('ok',)])


def config():
    pid = int(cmd('systemctl', 'show', '-p', 'MainPID', '--value', SERVICE))
    require(pid > 1 and Path(f'/proc/{pid}/cwd').resolve() == APP.resolve())
    env = Path(f'/proc/{pid}/environ').read_bytes().split(b'\0')
    files = [x.split(b'=', 1)[1] for x in env if x.startswith(b'AGENT_OFFICE_REQUESTS_CONFIG=')]
    if not files:
        require(not ADAPTER.exists())
        return None
    require(len(files) == 1)
    cfg = json.loads(Path(os.fsdecode(files[0])).read_text())
    require(cfg['mode'] in ('controlled', 'read-only'))
    return cfg


def audit(cfg, *, preflight=False):
    """Run as the Office user. Never send a credential to an audit socket."""
    if not cfg or cfg['mode'] != 'controlled':
        return 'OFF'
    binding, = cfg['offices']
    if 'auditSocket' not in cfg:
        # A dedicated legacy auditor must not see a second repository. Catch this
        # before stopping the last healthy process, including from the RC44 GUI.
        if preflight:
            host = local_ip()
            require(cfg['server'].rstrip('/') == f'https://{host}:8443')
            tls = ssl.create_default_context(cafile=cfg['caFile'])
            headers = {'Authorization': 'token ' + Path(cfg['auditTokenFile']).read_text().strip()}
            repos = json.loads(get(http.client.HTTPSConnection(host, 8443, context=tls, timeout=5),
                                   '/api/v1/user/repos?limit=2', headers))
            require(isinstance(repos, list) and len(repos) == 1 and repos[0]['id'] == binding['repositoryId'])
        return 'N/A'
    require('auditTokenFile' not in cfg)
    endpoint = cfg['auditSocket']
    path = Path(endpoint['path'])
    uid = endpoint['uid']
    require(type(uid) is int and uid > 0 and uid != os.getuid())
    require(path.is_absolute() and path.resolve(strict=True) == path)
    for parent in path.parents:
        info = parent.lstat()
        require(not info.st_mode & 0o022 and
                (info.st_uid == 0 or parent == path.parent and info.st_uid == uid))
    info = path.lstat()
    require(stat.S_ISSOCK(info.st_mode) and info.st_uid == uid and stat.S_IMODE(info.st_mode) == 0o660)
    scope = json.loads(get(unix(str(path)), '/scope'))
    require(scope['version'] == 1 and scope['mode'] == 'repository-metadata-only')
    require(all(scope[k] == binding[k] for k in ('server', 'repository', 'repositoryId')))
    require(re.fullmatch(r'[\w.-]+/[\w.-]+', binding['repository']))
    repo = json.loads(get(unix(str(path)), '/api/v1/repos/' + binding['repository']))
    require(repo['id'] == binding['repositoryId'] and repo['private'] is True)
    return 'PASS'


def ownership(cfg):
    binding, = cfg['offices']
    host = local_ip()
    require(cfg['server'].rstrip('/') == f'https://{host}:8443')
    require(re.fullmatch(r'[\w.-]+/[\w.-]+', binding['repository']))
    tls = ssl.create_default_context(cafile=cfg['caFile'])
    raw = get(http.client.HTTPSConnection(host, 8443, context=tls, timeout=4),
              '/api/v1/repos/' + binding['repository'] + '/contents/lease.json?ref=aop-control',
              {'Authorization': 'token ' + Path(cfg['trackerTokenFile']).read_text().strip()})
    lease = json.loads(base64.b64decode(json.loads(raw)['content']))
    cache = json.loads(cmd('git', '-C', DATA / 'requests/owner.git', 'show', 'FETCH_HEAD:lease.json'))
    require(lease == cache and lease['holder'] and lease['generation'] == binding['owner']['generation']
            and lease['instance'] == cfg['instance'] and lease['repositoryId'] == binding['repositoryId'])


def probe(key):
    if key == 'Network':
        require(not ipaddress.ip_address(local_ip()).is_loopback)
    elif key == 'Filesystem':
        require(APP.is_dir() and DATA.parent.is_dir() and os.access(DATA.parent, os.W_OK))
    elif key == 'Docker':
        require('name=rootless' in json.loads(docker('info', '--format', '{{json .SecurityOptions}}')))
    elif key == 'Forgejo':
        local(3000, '/api/healthz')
    elif key == 'Nginx':
        require(cmd('systemctl', 'is-active', 'nginx.service') == 'active')
    elif key == 'Forgejo HTTPS':
        https(8443, '/api/healthz')
    elif key == 'Office HTTPS':
        require(json.loads(https(443, '/api/health'))['ok'] is True)
    elif key == 'Office':
        require(json.loads(local(4600, '/api/health'))['ok'] is True)
        config()
    elif key == 'SQLite':
        check_db(DATA / 'configuration.sqlite3')
        cfg = config()
        if cfg and cfg['mode'] == 'controlled':
            check_db(DATA / 'requests/operations.sqlite3')
    elif key == 'Forgejo Audit':
        return audit(config())
    elif key == 'MCP Backend':
        if not config():
            return 'OFF'
        require(json.loads(get(unix(DATA / 'request-gateway/requests.sock'), '/health'))['ready'] is True)
    elif key == 'Forgejo Ownership':
        cfg = config()
        if not cfg or cfg['mode'] != 'controlled':
            return 'N/A'
        ownership(cfg)
    elif key == 'Plugin & Skills':
        require(owned(False)['State']['Running'])
        result = get(unix(PLUGINS / 'socket/plugins.sock'), '/admin/status',
                     {'Content-Type': 'application/json'}, b'{}')
        require('skills' in json.loads(result))
    elif key == 'MCP Adapter':
        cfg = config()
        if not ADAPTER.exists():
            require(not cfg)
            return 'OFF'
        state = json.loads(ADAPTER.read_text())
        info = owned(True)
        require(cfg and info['State']['Running'] and info['State']['Health']['Status'] == 'healthy')
        require(state['image'] == info['Config']['Image'] == json.loads((APP / 'release.json').read_text())['requestAdapterTag'])
        require(local(int(state['port']), '/health') == b'ok')
    else:
        raise ValueError('unknown probe')
    return 'PASS'


GROUPS = {
    'network': ['Network', 'Filesystem'],
    'infra': ['Docker', 'Forgejo'],
    'proxy': ['Nginx', 'Forgejo HTTPS'],
    'office': ['Office', 'Office HTTPS', 'SQLite', 'Forgejo Audit', 'MCP Backend', 'Forgejo Ownership'],
    'extras': ['Plugin & Skills', 'MCP Adapter'],
}
ALL = sum(GROUPS.values(), [])
PRIVILEGED = {'Forgejo HTTPS', 'Office HTTPS'}


def worker(*args, timeout=30):
    return cmd('runuser', '-u', USER, '--', '/usr/bin/python3', '-I',
               Path(__file__).resolve(), '_worker', *args, timeout=timeout)


def check(keys):
    status = {}
    for key in keys:
        try:
            status[key] = probe(key)
        except Exception:
            status[key] = 'FAIL'
    return status


def report(keys):
    private = [k for k in keys if k not in PRIVILEGED]
    result = check([k for k in keys if k in PRIVILEGED])
    if private:
        try:
            result.update(json.loads(worker('probe', *private)))
        except Exception:
            result.update(dict.fromkeys(private, 'FAIL'))
    for key in keys:
        print(f'[{result[key]}] {key}', flush=True)
    return 'FAIL' not in result.values()


def wait(keys, delay=True):
    end = time.monotonic() + LIMIT
    if delay:
        time.sleep(PAUSE)
    while True:
        if report(keys):
            return True
        if time.monotonic() + RETRY >= end:
            return False
        time.sleep(RETRY)


def user_action(action, keys):
    require(os.getuid() == pwd.getpwnam(USER).pw_uid)
    if action == 'probe':
        print(json.dumps(check(keys)))
    elif action == 'start':
        if ADAPTER.exists():
            change_container(True, True)
    elif action == 'stop':
        failed = False
        for adapter in (True, False):
            try:
                if not adapter or ADAPTER.exists():
                    change_container(adapter, False)
            except Exception:
                failed = True
        require(not failed)
    else:
        raise ValueError('unknown user action')


def units(uid):
    user = f'user@{uid}.service'
    net = 'agent-office-network.service'
    infra = 'agent-office-infra.service'
    proxy = 'agent-office-proxy-ready.service'
    containers = 'agent-office-containers.service'
    health = 'agent-office-health.service'

    def oneshot(action, after, *, extra='', install='', timeout=160):
        return f"""[Unit]
Description=Agent Office Palace ({action})
After={after}
Wants={after}
RequiresMountsFor={HOME} {APP.parent}
[Service]
Type=oneshot
RemainAfterExit=yes
TimeoutStartSec={timeout}
ExecStart={CLI} {action}
{extra}{install}"""

    def order(name, requires=False):
        return f"[Unit]\nAfter={name}\n{'Requires' if requires else 'Wants'}={name}\n"

    enabled = '[Install]\nWantedBy=multi-user.target\n'
    return {
        net: oneshot('network', 'network-online.target'),
        user + '.d/75-office-order.conf': order(net),
        'forgejo.service.d/75-office-order.conf': order(net),
        infra: oneshot('infra', f'{net} {user} forgejo.service'),
        'nginx.service.d/75-office-order.conf': order(infra),
        proxy: oneshot('proxy', f'{infra} nginx.service'),
        SERVICE + '.d/75-office-order.conf': (
            order(proxy, True) + f'After={user} nginx.service forgejo.service\n'
            f'[Service]\nEnvironment=AGENT_OFFICE_PLUGIN_BARRIER={BLOCK}\nTimeoutStopSec=90\n'
            f'ExecStartPre={CLI} audit-ready\n'),
        # Kept active across ordinary Office restarts. Stop the two owned
        # containers only when the system goes down, before Office and Docker.
        containers: oneshot('arm', SERVICE, extra=f'ExecStop={CLI} stop\nTimeoutStopSec=60\n', install=enabled),
        health: oneshot('boot', containers + ' ' + SERVICE, install=enabled, timeout=360),
        'agent-office-updates-apply.service.d/75-office-order.conf': f'[Unit]\nAfter={health}\n',
    }


HEADER = '# Managed by Agent Office Palace boot coordinator\n'


def audit_unit():
    return f"""[Unit]
Description=Agent Office Palace isolated Forgejo metadata audit
After=network.target forgejo.service agent-office-proxy-ready.service
Before={SERVICE}
Wants=forgejo.service
PartOf={SERVICE}
ConditionPathExists={AUDIT_ETC}/config.json
[Service]
Type=exec
User={AUDITOR}
Group={USER}
SupplementaryGroups={AUDITOR}
RuntimeDirectory={AUDIT_SOCKET.parent.name}
RuntimeDirectoryMode=0750
ExecStart=/usr/bin/python3 -I -B {APP}/distribution/forgejo-audit/server.py --config {AUDIT_ETC}/config.json --socket {AUDIT_SOCKET}
ExecStartPost={CLI} audit-listener
TimeoutStartSec=30
Restart=on-failure
RestartSec=3
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
LockPersonality=yes
CapabilityBoundingSet=
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6
InaccessiblePaths=-{HOME} -/var/lib/forgejo /run/user
UMask=0077
"""


def install_audit():
    # Existing manually provisioned brokers, including private socket paths and
    # UIDs, are operator-owned. Do not adopt or restart them.
    unit = UNIT / AUDIT_UNIT
    drop = UNIT / (SERVICE + '.d/55-audit.conf')
    if any(p.is_symlink() or p.exists() and not p.read_text().startswith(HEADER) for p in (unit, drop)):
        return
    fresh = not unit.exists()
    if fresh and (AUDIT_ETC.exists() or AUDIT_ETC.is_symlink() or
                  cmd('systemctl', 'show', '-p', 'LoadState', '--value', AUDIT_UNIT) != 'not-found'):
        return
    try:
        account = pwd.getpwnam(AUDITOR)
    except KeyError:
        require(fresh or not AUDIT_ETC.exists())
        cmd('useradd', '--system', '--user-group', '--no-create-home', '--home-dir', '/nonexistent',
            '--shell', '/usr/sbin/nologin', AUDITOR, timeout=30)
        account = pwd.getpwnam(AUDITOR)
    else:
        if fresh:  # Never take over an existing service identity.
            return
    require(account.pw_uid > 0 and account.pw_shell == '/usr/sbin/nologin' and account.pw_dir == '/nonexistent')
    put(unit, HEADER + audit_unit())
    put(drop, HEADER + f'[Unit]\nWants={AUDIT_UNIT}\nAfter={AUDIT_UNIT}\n')


def put(path, text, executable=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    require(not path.is_symlink())
    if path.exists():
        require(HEADER in path.read_text()[:100])
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        os.fchmod(f.fileno(), 0o755 if executable else 0o644)
        f.write(text.encode())
    os.replace(f.name, path)


def install():
    require((ETC / 'forgejo/ready').is_file() and (APP / 'release.json').is_file())
    files = units(pwd.getpwnam(USER).pw_uid)
    BOOT.mkdir(exist_ok=True)
    # This installation is already up. Only cold boots wait between phases.
    require(not BLOCK.exists())
    install_audit()
    (BOOT / 'warm').touch()
    put(CLI, '#!/usr/bin/python3 -I\n' + HEADER + Path(__file__).read_text(), True)
    for name, data in files.items():
        put(UNIT / name, HEADER + data)
    cmd('systemctl', 'daemon-reload', timeout=30)
    cmd('systemctl', 'enable', 'agent-office-health.service', 'agent-office-containers.service', timeout=30)
    # Arm the very first shutdown without starting an inactive Office.
    if cmd('systemctl', 'show', '-p', 'ActiveState', '--value', SERVICE) == 'active':
        cmd('systemctl', 'start', 'agent-office-containers.service', timeout=40)


def main(action, args):
    if action == 'audit-listener':
        require(os.getuid() == pwd.getpwnam(AUDITOR).pw_uid)
        end = time.monotonic() + 15
        while True:
            try:
                scope = json.loads(get(unix(str(AUDIT_SOCKET)), '/scope'))
                return scope['version'] == 1 and scope['mode'] == 'repository-metadata-only'
            except (FileNotFoundError, ConnectionRefusedError):
                if time.monotonic() >= end:
                    raise
                time.sleep(0.1)
    if action in ('audit-preflight', 'audit-ready'):
        require(os.getuid() == pwd.getpwnam(USER).pw_uid)
        path = args[0] if action == 'audit-preflight' else os.getenv('AGENT_OFFICE_REQUESTS_CONFIG')
        if not path:
            return True
        cfg = json.loads(Path(path).read_text())
        if action == 'audit-preflight':
            audit(cfg, preflight=True)
            return True
        # A Type=exec service can start before its Unix listener is bound.
        end = time.monotonic() + 20
        while True:
            try:
                audit(cfg)
                return True
            except (FileNotFoundError, ConnectionRefusedError, TimeoutError):
                if time.monotonic() >= end:
                    raise
                time.sleep(0.25)
    if action == '_worker':
        user_action(*args[:1], args[1:])
        return True
    require(os.getuid() == 0 and not args)
    if action == 'install':
        install()
        return True
    if action == 'arm':
        return True
    if action == 'stop':
        worker('stop', timeout=50)
        return True
    if action in ('network', 'infra', 'proxy'):
        BOOT.mkdir(exist_ok=True)
        cold = not (BOOT / 'warm').exists()
        if cold and action == 'network':
            BLOCK.touch()
        return wait(GROUPS[action], cold)
    require(action in ('boot', 'wait', 'status'))
    if action == 'boot':
        ready = wait(GROUPS['office'])
        BLOCK.unlink(missing_ok=True)
        if ready:
            try:
                worker('start')
            except Exception:
                ready = False
        ok = wait(ALL) if ready else False
        (BOOT / 'warm').touch()
    elif action == 'wait':
        ok = wait(ALL, False)
    else:
        ok = report(ALL)
    print('SYSTEM GATE: ' + ('GREEN' if ok else 'RED'), flush=True)
    return ok


if __name__ == '__main__':
    try:
        success = main(sys.argv[1] if len(sys.argv) > 1 else 'status', sys.argv[2:])
    except Exception as error:
        print('SYSTEM GATE: RED (' + type(error).__name__ + ')', file=sys.stderr)
        success = False
    sys.exit(0 if success else 1)
