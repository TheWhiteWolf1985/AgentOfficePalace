"""Fixed publisher protocol for a dedicated non-root Git checkout owner. No shell API."""
import argparse
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import selectors
import sqlite3
import stat
import subprocess
import sys
import time
import unicodedata

MAX_INPUT = 65536
MAX_FILES = 32
MAX_FILE = 1048576
MAX_TOTAL = 4194304
MAX_PENDING_FILES = 10000
MAX_PENDING_BYTES = 64 * 1024 * 1024
MAX_PENDING_HISTORY = 256 * 1024 * 1024
REGISTRY_LIMIT = 4194304


class Closed(Exception):
    pass


def require(value, code):
    if not value:
        raise Closed(code)


REGISTRY = '99_Controllo/evidenze/fonti.json'


def verify_backlinks(original, candidate, pages):
    """Independently reproduce the only allowed metadata transformation."""
    data = json.loads(original)
    def encode():
        return (json.dumps(data, ensure_ascii=False, indent=2) + '\n').encode()
    require(encode() == original, 'INVALID_SOURCE_REGISTRY')
    sources = {s['id']: s['pages'] for s in data['sources']}
    require(len(sources) == len(data['sources']), 'INVALID_SOURCE_REGISTRY')
    for name, raw in pages:
        header = re.match(r'^---\n([\s\S]*?)\n---(?:\n|$)', raw.decode().replace('\r\n', '\n'))
        require(header, 'INVALID_PAGE_METADATA')
        def value(key):
            entries = [s for s in header[1].split('\n') if s.startswith(key + ':')]
            require(len(entries) == 1, 'INVALID_PAGE_METADATA')
            return json.loads(entries[0].split(':', 1)[1])
        ids = value('fonti')
        require(type(ids) is list and set(ids) <= sources.keys(), 'INVALID_PAGE_SOURCE')
        refs = set() if value('tipo') in ('fonte', 'estratto') else set(ids)
        for sid, paths in sources.items():
            require(type(paths) is list and len(set(paths)) == len(paths), 'INVALID_SOURCE_REGISTRY')
            if sid in refs and name not in paths:
                paths.append(name)
            elif sid not in refs and name in paths:
                paths.remove(name)
    require(candidate == encode(), 'INVALID_SOURCE_BACKLINKS')


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def digest(value):
    return hashlib.sha256(value if isinstance(value, bytes) else canonical(value).encode()).hexdigest()


def bounded_digest(stream, size):
    result = hashlib.sha256(); remaining = size
    while remaining:
        chunk = stream.read(min(remaining, 1024 * 1024))
        require(chunk, 'TARGET_PENDING_CHANGED'); remaining -= len(chunk); result.update(chunk)
    require(not stream.read(1), 'TARGET_PENDING_CHANGED')
    return result.hexdigest()


def private_file(path):
    path = Path(path)
    s = path.lstat()
    require(s.st_uid == os.getuid() and stat.S_ISREG(s.st_mode) and not s.st_mode & 0o077 and s.st_size <= 262144, 'PRIVATE_CONFIGURATION_REQUIRED')
    return path.read_text()


def safe_path(value):
    require(isinstance(value, str) and 0 < len(value.encode()) <= 512 and
            unicodedata.normalize('NFC', value) == value and
            not value.startswith(('/', '.')) and not re.search(r'[\\\x00-\x1f\x7f:]', value) and
            all(p not in ('', '.', '..', '.git', '.ssh', '.codex', '.agents') for p in value.split('/')), 'INVALID_DOCUMENT_PATH')


def matching(value, rules):
    return any(value.startswith(r) if r.endswith('/') else value == r for r in rules)


def registry_change(before, after, pages, sources_scope=None):
    def strict(items):
        require(len(items) == len(dict(items)), 'REGISTRY_DUPLICATE_FIELD')
        return dict(items)
    original = json.loads(before.decode('utf-8-sig'), object_pairs_hook=strict)
    next_value = json.loads(after.decode('utf-8-sig'), object_pairs_hook=strict)
    sources, next_sources = original.pop('sources'), next_value.pop('sources')
    require(original == next_value and isinstance(sources, list) and isinstance(next_sources, list)
            and len(sources) == len(next_sources), 'REGISTRY_PROTECTED_METADATA_CHANGED')
    for left, right in zip(sources, next_sources):
        a = left.pop('pages')
        b = right.pop('pages')
        require(left == right, 'REGISTRY_PROTECTED_METADATA_CHANGED')
        if a != b:
            require(sources_scope is None or left.get('id') in sources_scope, 'REGISTRY_FOREIGN_SOURCE_CHANGED')
            require(isinstance(a, list) and isinstance(b, list) and all(isinstance(s, str) for s in a + b)
                    and len(b) == len(set(b)) and set(a).symmetric_difference(b) <= pages
                    and [p for p in a if p not in pages] == [p for p in b if p not in pages],
                    'REGISTRY_FOREIGN_PAGE_CHANGED')


def git(repo, args, env, limit=4194304):
    child = subprocess.Popen(['git', '-C', str(repo), *args], stdin=subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    selector = selectors.DefaultSelector()
    selector.register(child.stdout, selectors.EVENT_READ, True)
    selector.register(child.stderr, selectors.EVENT_READ, False)
    output = bytearray()
    deadline = time.monotonic() + 30
    try:
        while selector.get_map():
            require(time.monotonic() < deadline, 'TARGET_GIT_TIMEOUT')
            for key, _ in selector.select(0.2):
                chunk = os.read(key.fileobj.fileno(), 65536)
                if not chunk:
                    selector.unregister(key.fileobj)
                elif key.data:
                    output.extend(chunk)
                    require(len(output) <= limit, 'TARGET_OUTPUT_LIMIT')
        require(child.wait(timeout=2) == 0, 'TARGET_GIT_REJECTED')
        return bytes(output)
    finally:
        selector.close()
        if child.poll() is None:
            child.kill()
            child.wait()
        child.stdout.close()
        child.stderr.close()


class Receiver:
    def __init__(self, config, runner=git):
        self.cfg = config
        require(type(config.get('preservePending', False)) is bool, 'INVALID_PENDING_MODE')
        require(config.get('version') == 1 and os.getuid() != 0, 'DEDICATED_NON_ROOT_OWNER_REQUIRED')
        require(re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,99}', config.get('id', '')) is not None, 'INVALID_TARGET')
        self.repo = Path(config['checkout'])
        self.state = Path(config['state'])
        require(self.repo.is_absolute() and self.repo.resolve() == self.repo and self.state.is_absolute() and
                self.state.resolve() == self.state and not self.state.is_relative_to(self.repo), 'INVALID_TARGET_PATH')
        require(re.fullmatch(r'https://[^/@\s?#]+/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+\.git', config['remote']) is not None, 'INVALID_TARGET_REMOTE')
        require(re.fullmatch(r'[A-Za-z0-9_-][A-Za-z0-9_./-]{0,150}', config['branch']) is not None and '..' not in config['branch'], 'INVALID_TARGET_BRANCH')
        self.scope = {k: config[k] for k in ['allowed', 'protected', 'maxFiles', 'maxFileBytes', 'maxTotalBytes']}
        self.registry = config.get('sourceRegistry')
        require(self.registry is None or config.get('wikiBacklinks') is not True, 'CONFLICTING_REGISTRY_AUTHORITIES')
        if self.registry is not None:
            require(isinstance(self.registry, dict) and set(self.registry) in ({'path','format'}, {'path','format','sourceIds'})
                    and self.registry['path'] == REGISTRY and self.registry['format'] == 'wiki-source-pages-v1', 'INVALID_REGISTRY_SCOPE')
            if 'sourceIds' in self.registry:
                ids = self.registry['sourceIds']
                require(isinstance(ids, list) and 1 <= len(ids) <= 64
                        and all(isinstance(s, str) and re.fullmatch(r'[A-Za-z0-9._-]{1,80}', s) for s in ids)
                        and len(set(ids)) == len(ids), 'INVALID_REGISTRY_SCOPE')
            self.scope['sourceRegistry'] = self.registry
        require(0 < config['maxFiles'] <= MAX_FILES and 0 < config['maxFileBytes'] <= MAX_FILE and 0 < config['maxTotalBytes'] <= MAX_TOTAL, 'INVALID_TARGET_LIMIT')
        require(config['allowed'] and len(config['allowed']) <= 128 and len(config['protected']) <= 128, 'INVALID_TARGET_SCOPE')
        for rule in config['allowed'] + config['protected']:
            safe_path(rule.rstrip('/'))
        self.run = runner
        self.env = {k: os.environ[k] for k in ['PATH', 'HOME', 'LANG'] if k in os.environ}
        options = [('credential.helper', ''), ('core.hooksPath', '/dev/null'), ('http.followRedirects', 'false'),
                   ('http.sslVerify', 'true'), ('core.autocrlf', 'false'), ('core.fsmonitor', 'false'),
                   ('merge.autoStash', 'false'), ('core.fileMode', 'true')]
        if config.get('tokenFile'):
            token = private_file(config['tokenFile']).strip()
            require(0 < len(token) <= 1024 and '\n' not in token, 'INVALID_READ_CREDENTIAL')
            options.append(('http.extraHeader', 'Authorization: Basic ' + base64.b64encode((config['login'] + ':' + token).encode()).decode()))
        if config.get('caFile'):
            options.append(('http.sslCAInfo', config['caFile']))
        for i, (k, v) in enumerate(options):
            self.env['GIT_CONFIG_KEY_' + str(i)] = k
            self.env['GIT_CONFIG_VALUE_' + str(i)] = v
        self.env.update(GIT_CONFIG_COUNT=str(len(options)), GIT_CONFIG_GLOBAL='/dev/null', GIT_CONFIG_NOSYSTEM='1', GIT_TERMINAL_PROMPT='0', GIT_OPTIONAL_LOCKS='0')

    def command(self, *args, limit=4194304):
        return self.run(self.repo, list(args), self.env, limit)

    def custody(self):
        # This enforces filesystem custody against other non-administrative UIDs.
        # Provisioning must also reserve this service UID for the forced command;
        # root and independently privileged writers remain outside that guarantee.
        for directory in [self.repo, self.state]:
            require(directory.is_dir() and directory.stat().st_uid == os.getuid() and not directory.stat().st_mode & 0o022, 'TARGET_NOT_EXCLUSIVE')
        require(not self.state.stat().st_mode & 0o077, 'PRIVATE_STATE_REQUIRED')
        for directory, folders, files in os.walk(self.repo, followlinks=False):
            for name in folders + files:
                s = (Path(directory) / name).lstat()
                require(s.st_uid == os.getuid() and not s.st_mode & 0o022 and
                        (stat.S_ISDIR(s.st_mode) or stat.S_ISREG(s.st_mode)), 'TARGET_NOT_EXCLUSIVE')
        require((self.repo / '.git').is_dir() and not (self.repo / '.git').is_symlink(), 'TARGET_CHECKOUT_REQUIRED')
        require(self.command('config', '--get', 'remote.origin.url').decode().strip() == self.cfg['remote'], 'TARGET_REMOTE_MISMATCH')
        require(self.command('symbolic-ref', 'HEAD').decode().strip() == 'refs/heads/' + self.cfg['branch'], 'TARGET_BRANCH_MISMATCH')
        # Reject executable local Git extensions even if no selected file changes them.
        raw = self.command('config', '--local', '--list').decode()
        require(not re.search(r'(?im)^(filter\.|alias\.|include\.|includeif\.|url\.|core\.worktree=|core\.sshcommand=|core\.fsmonitor=(?!false$)|core\.(?:splitindex|sparsecheckout)=true|extensions\.worktreeconfig=true)', raw), 'UNSAFE_TARGET_GIT_CONFIG')
        require(Path(self.command('rev-parse', '--show-toplevel').decode().strip()) == self.repo, 'TARGET_CHECKOUT_REQUIRED')

    def head(self):
        return self.command('rev-parse', 'HEAD').decode().strip()

    def clean(self):
        require(not self.command('status', '--porcelain=v1', '-z', '--untracked-files=all'), 'TARGET_DIRTY')

    def pending(self):
        """Inventory only: never stash, reset, clean, stage or commit a local edit."""
        for marker in ['index.lock', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer']:
            require(not (self.repo / '.git' / marker).exists(), 'TARGET_GIT_OPERATION_PENDING')
        if not self.cfg.get('preservePending', False):
            self.clean()
            return None
        raw = self.command('status', '--porcelain=v1', '-z', '--untracked-files=all')
        entries = raw.split(b'\0'); names = set(); i = 0
        while i < len(entries) and entries[i]:
            entry = entries[i]; i += 1
            require(len(entry) > 3 and entry[2:3] == b' ', 'TARGET_PENDING_UNSUPPORTED')
            code = entry[:2]
            require(b'U' not in code and code not in [b'AA', b'DD'], 'TARGET_LOCAL_CONFLICT')
            names.add(entry[3:])
            if b'R' in code or b'C' in code:
                require(i < len(entries) and entries[i], 'TARGET_PENDING_UNSUPPORTED')
                names.add(entries[i]); i += 1
        names.update(p for p in self.command('ls-files', '--others', '--ignored', '--exclude-standard', '-z').split(b'\0') if p)
        require(len(names) <= MAX_PENDING_FILES, 'TARGET_PENDING_LIMIT')
        files = []; total = 0
        for raw_name in sorted(names):
            name = raw_name.decode('utf-8', errors='strict')
            require(name and not name.startswith('/') and '\\' not in name and
                    all(p not in ['', '.', '..', '.git'] for p in name.split('/')), 'TARGET_PENDING_UNSUPPORTED')
            file = self.repo / name
            if not file.exists():
                require(not file.is_symlink(), 'TARGET_SYMLINK')
                files.append({'path': name, 'missing': True}); continue
            before = file.lstat()
            require(stat.S_ISREG(before.st_mode), 'TARGET_PENDING_UNSUPPORTED')
            total += before.st_size
            require(total <= MAX_PENDING_BYTES, 'TARGET_PENDING_LIMIT')
            with file.open('rb') as stream:
                value = bounded_digest(stream, before.st_size)
                after = os.fstat(stream.fileno())
            require((before.st_ino, before.st_dev, before.st_size, before.st_mtime_ns) ==
                    (after.st_ino, after.st_dev, after.st_size, after.st_mtime_ns), 'TARGET_PENDING_CHANGED')
            files.append({'path': name, 'sha256': value, 'bytes': before.st_size, 'mode': stat.S_IMODE(before.st_mode),
                          'inode': before.st_ino, 'device': before.st_dev, 'mtimeNs': before.st_mtime_ns})
        staged = self.command('diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '--no-ext-diff', '-z')
        result = {'version': 1, 'status': base64.b64encode(raw).decode(), 'staged': base64.b64encode(staged).decode(), 'files': files}
        require(len(canonical(result).encode()) <= 240000, 'TARGET_PENDING_LIMIT')
        return result

    def no_local_conflict(self, pending, files):
        if pending is None:
            return
        for local in pending['files']:
            for remote in files:
                a, b = [unicodedata.normalize('NFC', p).casefold() for p in [local['path'], remote['path']]]
                require(a != b and not a.startswith(b + '/') and not b.startswith(a + '/'), 'TARGET_LOCAL_CONFLICT')

    def preserve(self, key, pending, job):
        if pending is None:
            return None
        require(len(canonical(pending).encode()) + len(canonical(job).encode()) + 1024 <= 262144, 'TARGET_PENDING_LIMIT')
        root = self.state / 'pending'
        root.mkdir(mode=0o700, exist_ok=True)
        info = root.lstat()
        require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077, 'PRIVATE_STATE_REQUIRED')
        directory = root / digest(key.encode())
        marker = directory / 'snapshot.json'
        if directory.exists():
            state = directory.lstat()
            require(stat.S_ISDIR(state.st_mode) and state.st_uid == os.getuid() and not state.st_mode & 0o077 and marker.exists(), 'TARGET_PRESERVATION_INCOMPLETE')
            saved = json.loads(private_file(marker))
            require(saved.get('version') == 1 and saved.get('snapshot') == pending and saved.get('job') == job and
                    saved.get('capturedHead') in [job['base'], job['merge']], 'TARGET_PRESERVATION_INCOMPLETE')
            for index, file in enumerate(pending['files']):
                if not file.get('missing'):
                    self.backup_hash(directory / ('file-' + str(index)), file['sha256'], file['bytes'])
            self.backup_hash(directory / 'index', saved['index']['sha256'], saved['index']['bytes'])
            return str(directory)
        used = sum(p.stat().st_size for p in root.rglob('*') if p.is_file())
        required = sum(f.get('bytes', 0) for f in pending['files']) + (self.repo / '.git/index').stat().st_size
        require(used + required <= MAX_PENDING_HISTORY, 'TARGET_PENDING_LIMIT')
        directory.mkdir(mode=0o700)
        def copy(source, destination, size, expected=None):
            require(0 <= size <= MAX_PENDING_BYTES, 'TARGET_PENDING_LIMIT')
            descriptor = os.open(source, os.O_RDONLY | os.O_NOFOLLOW)
            with os.fdopen(descriptor, 'rb') as read, destination.open('xb') as write:
                os.fchmod(write.fileno(), 0o600)
                remaining = size
                while remaining:
                    chunk = read.read(min(remaining, 1024 * 1024))
                    require(chunk, 'TARGET_PENDING_CHANGED'); remaining -= len(chunk); write.write(chunk)
                require(not read.read(1), 'TARGET_PENDING_CHANGED')
                write.flush(); os.fsync(write.fileno())
            if expected:
                with destination.open('rb') as saved:
                    require(hashlib.file_digest(saved, 'sha256').hexdigest() == expected, 'TARGET_PENDING_CHANGED')
        for index, file in enumerate(pending['files']):
            if not file.get('missing'):
                copy(self.repo / file['path'], directory / ('file-' + str(index)), file['bytes'], file['sha256'])
        copy(self.repo / '.git/index', directory / 'index', (self.repo / '.git/index').stat().st_size)
        require(self.pending() == pending, 'TARGET_PENDING_CHANGED')
        with (directory / 'index').open('rb') as index:
            index_hash = hashlib.file_digest(index, 'sha256').hexdigest()
        saved = {'version': 1, 'snapshot': pending, 'job': job, 'capturedHead': self.head(),
                 'index': {'sha256': index_hash, 'bytes': (directory / 'index').stat().st_size}}
        with marker.open('x') as stream:
            os.fchmod(stream.fileno(), 0o600); stream.write(canonical(saved)); stream.flush(); os.fsync(stream.fileno())
        for folder in [directory, root, self.state]:
            descriptor = os.open(folder, os.O_RDONLY | os.O_DIRECTORY)
            try: os.fsync(descriptor)
            finally: os.close(descriptor)
        return str(directory)

    def backup_hash(self, path, expected, size):
        info = path.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077 and
                info.st_size == size, 'TARGET_PRESERVATION_INCOMPLETE')
        with path.open('rb') as stream:
            require(hashlib.file_digest(stream, 'sha256').hexdigest() == expected, 'TARGET_PRESERVATION_INCOMPLETE')

    def physical(self, files):
        result = []
        for f in files:
            path = self.repo / f['path']
            for parent in [path, *path.parents]:
                if parent == self.repo:
                    break
                require(not parent.is_symlink(), 'TARGET_SYMLINK')
            require(path.is_file() and path.stat().st_size == f['bytes'], 'TARGET_FILE_MISMATCH')
            require(digest(path.read_bytes()) == f['after'], 'TARGET_FILE_MISMATCH')
            result.append({'path': f['path'], 'sha256': f['after']})
        return result

    def validate(self, job):
        require(set(job) == {'version', 'target', 'instance', 'office', 'request', 'revision', 'attempt', 'repositoryId', 'base', 'merge', 'changeSet', 'files'}, 'INVALID_PUBLICATION_JOB')
        require(job['version'] == 1 and job['target'] == self.cfg['id'] and job['instance'] == self.cfg['instance'] and
                job['office'] == self.cfg['office'] and job['repositoryId'] == self.cfg['repositoryId'], 'TARGET_BINDING_MISMATCH')
        require(re.fullmatch(r'[a-f0-9-]{36}', job['request']) and all(type(job[k]) is int and job[k] > 0 for k in ['revision', 'attempt']), 'INVALID_PUBLICATION_JOB')
        require(all(re.fullmatch(r'(?:[a-f0-9]{40}|[a-f0-9]{64})', job[k]) for k in ['base', 'merge']) and re.fullmatch(r'[a-f0-9]{64}', job['changeSet']), 'INVALID_PUBLICATION_JOB')
        files = job['files']
        require(type(files) is list and 0 < len(files) <= self.cfg['maxFiles'] + bool(self.registry), 'CHANGESET_FILE_LIMIT')
        names = set()
        pages = 0
        for f in files:
            require(set(f) == {'path', 'operation', 'before', 'after', 'bytes'}, 'INVALID_CHANGED_FILE')
            safe_path(f['path'])
            registry = (self.registry is not None or self.cfg.get('wikiBacklinks') is True) and f['path'] == REGISTRY
            if registry:
                require(f['operation'] == 'update', 'INVALID_REGISTRY_CHANGE')
            else:
                pages += 1
                require(f['path'].lower().endswith('.md') and matching(f['path'], self.cfg['allowed']) and
                        not matching(f['path'], self.cfg['protected']) and f['path'].split('/')[-1].lower() not in ['agents.md', 'office_rules.md', 'second_brain.md'], 'DOCUMENT_PATH_FORBIDDEN')
            require(f['path'].lower() not in names, 'DUPLICATE_DOCUMENT_PATH')
            names.add(f['path'].lower())
            require((f['operation'] == 'create' and f['before'] is None or f['operation'] == 'update' and isinstance(f['before'], str) and re.fullmatch(r'[a-f0-9]{64}', f['before'])) and
                    re.fullmatch(r'[a-f0-9]{64}', f['after']) and type(f['bytes']) is int and
                    0 <= f['bytes'] <= (REGISTRY_LIMIT if registry else self.cfg['maxFileBytes']), 'INVALID_CHANGED_FILE')
        require(0 < pages <= self.cfg['maxFiles'], 'CHANGESET_FILE_LIMIT')
        require(sum(f['bytes'] for f in files) <= self.cfg['maxTotalBytes'], 'CHANGESET_BYTE_LIMIT')
        require(files == sorted(files, key=lambda x: x['path'].encode('utf-8')) and digest({'version': 1, 'base': job['base'], 'files': files}) == job['changeSet'], 'CHANGESET_DIGEST_MISMATCH')

    def apply(self, operation, job=None):
        self.custody()
        if operation == 'inspect':
            self.pending()
            return {'version': 1, 'target': self.cfg['id'], 'instance': self.cfg['instance'], 'office': self.cfg['office'],
                    'repositoryId': self.cfg['repositoryId'], 'remote': self.cfg['remote'], 'branch': self.cfg['branch'],
                    'wikiBacklinks': self.cfg.get('wikiBacklinks') is True, 'scopeDigest': digest(self.scope), 'head': self.head(), 'exclusive': 'dedicated-owner'}
        require(operation in ['publish', 'verify'], 'UNSUPPORTED_PUBLISHER_OPERATION')
        self.validate(job)
        key = job['request'] + ':' + str(job['revision']) + ':' + str(job['attempt']) + ':' + job['merge']
        journal = self.state / 'publications.sqlite3'
        try:
            fd = os.open(journal, os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_NOFOLLOW, 0o600)
            os.close(fd)
        except FileExistsError:
            pass
        info = journal.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077, 'PRIVATE_STATE_REQUIRED')
        with sqlite3.connect(journal) as db:
            db.execute('pragma synchronous=FULL')
            db.execute('create table if not exists jobs(id text primary key,fingerprint text not null,receipt text)')
            db.execute('create table if not exists preservations(id text primary key,snapshot text not null,directory text not null)')
            row = db.execute('select fingerprint,receipt from jobs where id=?', (key,)).fetchone()
            require(not row or row[0] == digest(job), 'PUBLICATION_KEY_CONFLICT')
            pending = self.pending()
            self.no_local_conflict(pending, job['files'])
            current = self.head()
            require(current in [job['base'], job['merge']], 'TARGET_DIVERGED')
            self.command('fetch', '--no-tags', 'origin', 'refs/heads/' + self.cfg['branch'])
            require(self.command('rev-parse', 'FETCH_HEAD').decode().strip() == job['merge'], 'REMOTE_ADVANCED')
            if operation == 'verify':
                require(row and row[1] and current == job['merge'], 'PUBLICATION_NOT_VERIFIED')
                self.physical(job['files'])
                return json.loads(row[1])
            saved = db.execute('select snapshot,directory from preservations where id=?', (key,)).fetchone()
            if saved and not (row and row[1]):
                require(pending == json.loads(saved[0]), 'TARGET_PENDING_CHANGED')
                require(self.preserve(key, pending, job) == saved[1], 'TARGET_PRESERVATION_INCOMPLETE')
            raw = self.command('diff', '--raw', '--no-abbrev', '--no-renames', '-z', job['base'], job['merge']).split(b'\0')
            actual = []
            for i in range(0, len(raw) - 1, 2):
                fields = raw[i].decode().split()
                require(len(fields) == 5 and fields[1] == '100644' and
                        (fields[4] == 'A' and fields[0] == ':000000' or fields[4] == 'M' and fields[0] == ':100644'), 'UNSUPPORTED_TARGET_CHANGE')
                name = raw[i + 1].decode('utf-8', errors='strict')
                actual.append((name, 'create' if fields[4] == 'A' else 'update'))
            require(sorted(actual, key=lambda x: x[0].encode('utf-8')) == [(f['path'], f['operation']) for f in job['files']], 'TARGET_CHANGESET_MISMATCH')
            if self.cfg.get('wikiBacklinks') is True and any(f['path'] == REGISTRY for f in job['files']):
                verify_backlinks(self.command('show', job['base'] + ':' + REGISTRY, limit=4194304),
                                 self.command('show', job['merge'] + ':' + REGISTRY, limit=4194304),
                                 [(f['path'], self.command('show', job['merge'] + ':' + f['path'], limit=4194304 if f['path'] == REGISTRY else self.cfg['maxFileBytes']))
                                  for f in job['files'] if f['path'] != REGISTRY])
            for f in job['files']:
                managed = self.registry is not None and f['path'] == REGISTRY
                limit = REGISTRY_LIMIT if f['path'] == REGISTRY else self.cfg['maxFileBytes']
                after = self.command('show', job['merge'] + ':' + f['path'], limit=limit)
                require(len(after) == f['bytes'] and digest(after) == f['after'], 'TARGET_CHANGESET_MISMATCH')
                after.decode('utf-8', errors='strict')
                if f['operation'] == 'update':
                    before = self.command('show', job['base'] + ':' + f['path'], limit=limit)
                    require(digest(before) == f['before'], 'TARGET_BASE_MISMATCH')
                    if managed:
                        registry_change(before, after, {entry['path'] for entry in job['files'] if entry['path'] != REGISTRY},
                                        self.registry.get('sourceIds'))
                if current == job['base']:
                    local = self.repo / f['path']
                    require(not local.is_symlink(), 'TARGET_SYMLINK')
                    if f['operation'] == 'create':
                        require(not local.exists(), 'TARGET_LOCAL_CONFLICT')
                    else:
                        require(local.is_file() and digest(local.read_bytes()) == f['before'], 'TARGET_BASE_MISMATCH')
            require(self.pending() == pending, 'TARGET_PENDING_CHANGED')
            if not row:
                directory = self.preserve(key, pending, job)
                db.execute('insert into jobs values(?,?,NULL)', (key, digest(job)))
                if directory is not None:
                    db.execute('insert into preservations values(?,?,?)', (key, canonical(pending), directory))
                db.commit()
            elif pending is not None and not saved and not row[1]:
                directory = self.preserve(key, pending, job)
                db.execute('insert into preservations values(?,?,?)', (key, canonical(pending), directory)); db.commit()
            if current == job['base']:
                self.command('merge', '--ff-only', '--no-overwrite-ignore', job['merge'])
            require(self.head() == job['merge'], 'TARGET_SHA_MISMATCH')
            require(self.pending() == pending, 'TARGET_PENDING_CHANGED')
            files = self.physical(job['files'])
            if row and row[1]:
                return json.loads(row[1])
            receipt = {'version': 1, 'target': self.cfg['id'], 'request': job['request'], 'revision': job['revision'], 'attempt': job['attempt'],
                       'base': job['base'], 'merge': job['merge'], 'changeSet': job['changeSet'], 'files': files, 'verifiedAt': int(time.time() * 1000)}
            receipt['digest'] = digest(receipt)
            db.execute('update jobs set receipt=? where id=?', (canonical(receipt), key))
            db.commit()
            return receipt


def serve(config_file, payload):
    # Checkout updates stay readable by the operator-provisioned reader group.
    # Private state, locks and recovery copies all use explicit0700/0600 modes.
    os.umask(0o027)
    require(set(payload) <= {'operation', 'job'} and 'operation' in payload, 'INVALID_PUBLISHER_COMMAND')
    cfg = json.loads(private_file(config_file))
    receiver = Receiver(cfg)
    receiver.custody()
    lock = receiver.state / 'writer.lock'
    require(not lock.is_symlink(), 'INVALID_WRITER_LOCK')
    descriptor = os.open(lock, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, 'a') as held:
        os.fchmod(held.fileno(), 0o600)
        try:
            fcntl.flock(held, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Closed('PUBLISHER_BUSY')
        return receiver.apply(payload['operation'], payload.get('job'))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', required=True, type=Path)
    args = parser.parse_args()
    try:
        raw = sys.stdin.buffer.read(MAX_INPUT + 1)
        require(len(raw) <= MAX_INPUT, 'PUBLISHER_INPUT_LIMIT')
        result = serve(args.config, json.loads(raw.decode('utf-8', errors='strict')))
        print(canonical({'ok': True, 'result': result}))
    except Exception as error:
        code = str(error) if isinstance(error, Closed) else 'PUBLISHER_UNAVAILABLE'
        print(canonical({'ok': False, 'error': code}))
        raise SystemExit(1)
