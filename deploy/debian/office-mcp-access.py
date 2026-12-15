"""Local administrator provisioning. Never exposed as an MCP tool or agent skill."""
import argparse
import base64
from contextlib import contextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import secrets
import stat
import time


def private(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077:
        raise ValueError('Private regular file required')
    return json.loads(path.read_text())


@contextmanager
def registry_lock(grants_file):
    lock = grants_file.with_name(grants_file.name + '.renew-lock')
    with lock.open('x') as held:
        try:
            os.fchmod(held.fileno(), 0o600)
            yield
        finally:
            lock.unlink()


def apply(config_file, command, subject=None, offices=(), write=False, output=None, grant_id=None, now=None, permanent=False, no_expiry=False):
    now = time.time() if now is None else now
    config = private(config_file)
    if config.get('version') != 1 or config.get('mode') not in ['read-only', 'controlled']:
        raise ValueError('Unsupported configured runtime')
    grants_file = Path(config['grantsFile'])
    allow_permanent = config['mode'] == 'controlled' and config.get('permanentMachineGrants') is True
    with registry_lock(grants_file):
        info = grants_file.stat(); rows = private(grants_file)
        if command == 'list':
            return [{**{k: row.get(k) for k in ['id', 'subject', 'offices', 'actions', 'expires', 'revoked']},
                     'lifetime': row.get('lifetime', 'no-expiry' if 'expires' in row and row['expires'] is None else 'temporary')} for row in rows]
        if command == 'revoke':
            found = [row for row in rows if row['id'] == grant_id]
            if len(found) != 1:
                raise ValueError('Unknown grant')
            found[0]['revoked'] = True
            result = {'id': grant_id, 'revoked': True}
        elif command == 'make-permanent':
            found = [row for row in rows if row['id'] == grant_id]
            if not allow_permanent or len(found) != 1:
                raise ValueError('Permanent access is disabled or grant is unknown')
            grant = found[0]
            if (grant.get('revoked') is not False or grant.get('instance') != config['instance'] or 'browserAccount' in grant
                    or not grant.get('offices') or not set(grant['offices']) <= {o['id'] for o in config['offices']}):
                raise ValueError('Only an existing, unrevoked machine grant may become permanent')
            expiry = grant.get('expires')
            if 'lifetime' not in grant and type(expiry) in (float, int) and math.isfinite(expiry):
                grant.update(lifetime='permanent', expires=None)
            elif grant.get('lifetime') != 'permanent' or 'expires' not in grant or expiry is not None:
                raise ValueError('Invalid grant lifetime')
            result = {'id': grant_id, 'expires': None, 'lifetime': 'permanent'}
        elif command == 'grant':
            allowed = {office['id'] for office in config['offices']}
            if not subject or len(subject) > 100 or not offices or len(rows) >= 256 or not set(offices) <= allowed or write and config['mode'] != 'controlled':
                raise ValueError('Invalid subject, office scope or action')
            if output is None or not output.is_absolute() or output.exists():
                raise ValueError('Choose a new absolute private output file')
            token = base64.urlsafe_b64encode(secrets.token_bytes(32)).decode().rstrip('=')
            if no_expiry and ('permanentMachineGrants' in config or 'auditSocket' in config or permanent):
                raise ValueError('Use explicitly enabled permanent grants for this profile')
            if permanent and not allow_permanent:
                raise ValueError('Permanent access is disabled for this installation')
            grant_id = secrets.token_hex(12); expires = None if permanent or no_expiry else int((now + 86400) * 1000)
            lifetime = {'lifetime': 'permanent'} if permanent else {}
            actions = ['discover', 'read'] + (['submit', 'clarify'] if write else [])
            rows.append({'id': grant_id, 'hash': hashlib.sha256(token.encode()).hexdigest(), 'subject': subject,
                         'instance': config['instance'], 'offices': list(dict.fromkeys(offices)), 'actions': actions,
                         'expires': expires, **lifetime, 'revoked': False, 'assignedRequests': []})
            from datetime import datetime, timezone
            # Secret is emitted only to a new service-user 0600 file, never stdout or package.
            with output.open('x') as stream:
                os.fchmod(stream.fileno(), 0o600)
                json.dump({'instance': config['instance'], 'token': token, **lifetime,
                           'expires': None if permanent or no_expiry else datetime.fromtimestamp(expires / 1000, timezone.utc).isoformat()}, stream)
                stream.flush(); os.fsync(stream.fileno())
            result = {'id': grant_id, 'expires': expires, 'output': str(output), 'actions': actions}
        else:
            raise ValueError('Unsupported operation')
        temporary = grants_file.with_name(grants_file.name + '.' + secrets.token_hex(8) + '.tmp')
        try:
            with temporary.open('x') as stream:
                os.fchmod(stream.fileno(), 0o600); os.fchown(stream.fileno(), info.st_uid, info.st_gid)
                json.dump(rows, stream); stream.flush(); os.fsync(stream.fileno())
            os.replace(temporary, grants_file)
            descriptor = os.open(grants_file.parent, os.O_RDONLY | os.O_DIRECTORY)
            try: os.fsync(descriptor)
            finally: os.close(descriptor)
        finally:
            temporary.unlink(missing_ok=True)
        return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, required=True)
    commands = parser.add_subparsers(dest='command', required=True)
    grant = commands.add_parser('grant'); grant.add_argument('--subject', required=True); grant.add_argument('--office', action='append', required=True); grant.add_argument('--write', action='store_true'); grant.add_argument('--output', type=Path, required=True); grant.add_argument('--permanent', action='store_true')
    convert = commands.add_parser('make-permanent'); convert.add_argument('--id', required=True)
    grant.add_argument('--no-expiry', action='store_true', help='Provision a revocable machine grant without automatic expiry')
    revoke = commands.add_parser('revoke'); revoke.add_argument('--id', required=True)
    commands.add_parser('list')
    args = parser.parse_args()
    if os.getuid() == 0:
        raise SystemExit('Use runuser -u agentoffice from the administrative VM console; no root file writes')
    print(json.dumps(apply(args.config, args.command, getattr(args, 'subject', None), getattr(args, 'office', ()),
                           getattr(args, 'write', False), getattr(args, 'output', None), getattr(args, 'id', None),
                           permanent=getattr(args, 'permanent', False), no_expiry=getattr(args,'no_expiry',False))))
