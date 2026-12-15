#!/usr/bin/env python3
"""Disposable Linux fixture. Starts its own loopback Forgejo; never uses an installed database."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import pwd
import secrets
import signal
import socket
import ssl
import subprocess
import tempfile
import time
import urllib.error
import urllib.request


PORT = 53212  # The existing live-test harness only accepts this isolated endpoint.
SERVER = f"https://127.0.0.1:{PORT}/"


def wiki_pins(work, program):
    parser = """import json, sys
from pathlib import Path

def frontmatter(text):
    header, body = text[4:].split('\\n---\\n', 1)
    return {key: json.loads(value) for key, value in (line.split(':', 1) for line in header.splitlines())}, body

if __name__ == '__main__':
    home = Path(sys.argv[sys.argv.index('--vault') + 1])
    registry = json.loads((home / '99_Controllo/evidenze/fonti.json').read_text())
    item = next(row for row in registry['sources'] if row['id'] == 'S1')
    name = 'pages/old.md'
    note = (home / name).read_text()
    errors = []
    if note.startswith('---\\n'):
        fields, body = frontmatter(note)
        if ('S1' in fields['fonti']) != (name in item['pages']):
            errors.append(name + ': backlinks do not match')
        if 'S1' in fields['fonti'] and '[[sources/facts]]' not in body:
            errors.append(name + ': visible citation missing')
    print(json.dumps({'errors': errors}))
    raise SystemExit(bool(errors))
"""
    trivial = "print('{\"errors\": []}')\n"
    prefix = "99_Controllo/strumenti/"
    sources = {prefix + name: code for name, code in {
        "wiki.py": parser, "verifica_metodo.py": trivial, "verifica_documenti.py": trivial,
        "contratto_documentale.json": "{}", "legacy_documenti.json": "{}",
    }.items()}
    pins = work / "synthetic-wiki-pins.json"
    sha = lambda data: hashlib.sha256(data).hexdigest()
    pins.write_text(json.dumps({name: sha(code.encode()) for name, code in sources.items()}))
    pins.chmod(0o644)
    path = work / "synthetic-wiki-fixture.json"
    path.write_text(json.dumps({"program": str(program.resolve(strict=True)), "pins": str(pins),
                                "digest": sha((sha(program.read_bytes()) + ":" + sha(pins.read_bytes())).encode()),
                                "sources": sources}))
    path.chmod(0o644)
    return path


def proc_as(user, *args, home=None):
    who = pwd.getpwnam(user)
    home = home or who.pw_dir
    return ["setpriv", "--reuid", str(who.pw_uid), "--regid", str(who.pw_gid), "--clear-groups",
            "env", "-i", f"HOME={home}", "PATH=/usr/bin:/bin", *map(str, args)]


def private(path, data, user):
    who = pwd.getpwnam(user)
    if not isinstance(data, str):
        data = json.dumps(data)
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, "w") as stream:
        stream.write(data)
        os.fchown(stream.fileno(), who.pw_uid, who.pw_gid)


def owned_dir(path, user, mode=0o700, group=None):
    who = pwd.getpwnam(user)
    path.mkdir(mode=mode)
    os.chown(path, who.pw_uid, who.pw_gid if group is None else group)
    path.chmod(mode)
    return path


def basic(login, password):
    return "Basic " + base64.b64encode(f"{login}:{password}".encode()).decode()


def serve(*argv, logfile):
    with logfile.open("wb") as stream:
        return subprocess.Popen(argv, stdin=subprocess.DEVNULL, stdout=stream, stderr=stream, start_new_session=True)


def stop(process):
    if process and process.poll() is None:
        os.killpg(process.pid, signal.SIGTERM)
        try:
            process.wait(12)
        except subprocess.TimeoutExpired:
            os.killpg(process.pid, signal.SIGKILL)
            process.wait(4)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--forgejo", type=Path, required=True)
    parser.add_argument("--node", type=Path, required=True)
    parser.add_argument("--fixture", type=Path, required=True)
    parser.add_argument("--forgejo-user", required=True)
    parser.add_argument("--office-user", required=True)
    parser.add_argument("--audit-user", required=True)
    parser.add_argument("--provider-work", type=Path, required=True)
    args = parser.parse_args()
    assert os.getuid() == 0
    assert len({pwd.getpwnam(u).pw_uid for u in (args.forgejo_user, args.office_user, args.audit_user)}) == 3
    root = args.fixture.resolve(strict=True)
    assert root.name.startswith("aop-r3-fixture-")
    for file in ("forgejo-audit/server.py", "forgejo-audit/test-server.py", "tests/office-production-scope-live.test.js"):
        assert (root / file).is_file()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", PORT))
    provider_work = args.provider_work.resolve(strict=True)
    if os.statvfs(provider_work).f_flag & os.ST_NOEXEC:
        raise SystemExit("Forgejo requires an executable data volume for its Git hooks")
    with (tempfile.TemporaryDirectory(prefix="aop-r3-live-", dir="/run") as temp,
          tempfile.TemporaryDirectory(prefix="aop-r3-provider-", dir=provider_work) as persisted):
        work = Path(temp)
        work.chmod(0o755)
        provider_root = Path(persisted)
        provider_root.chmod(0o755)
        state = owned_dir(provider_root / "forgejo", args.forgejo_user)
        audit = owned_dir(work / "audit", args.audit_user, 0o750, pwd.getpwnam(args.office_user).pw_gid)
        credentials = owned_dir(work / "audit-private", args.audit_user)
        exchange = work / "doc-qa-20261209"
        exchange.mkdir(mode=0o755)
        office = owned_dir(exchange / "forgejo", args.office_user)
        config, key, ca = state / "app.ini", state / "tls.key", work / "ca.pem"
        subprocess.run(["openssl", "req", "-x509", "-nodes", "-newkey", "rsa:2048", "-days", "1",
                        "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
                        "-out", ca, "-keyout", key], capture_output=True, check=True, timeout=15)
        who = pwd.getpwnam(args.forgejo_user)
        os.chown(key, who.pw_uid, who.pw_gid)
        key.chmod(0o600)
        ca.chmod(0o644)
        private(config, f"""APP_NAME = Isolated audit test
RUN_MODE = prod
RUN_USER = {args.forgejo_user}
WORK_PATH = {state}
[database]
DB_TYPE = sqlite3
PATH = {state}/forgejo.db
[server]
PROTOCOL = https
HTTP_ADDR = 127.0.0.1
HTTP_PORT = {PORT}
DOMAIN = 127.0.0.1
ROOT_URL = {SERVER}
CERT_FILE = {ca}
KEY_FILE = {key}
DISABLE_SSH = true
OFFLINE_MODE = true
[security]
INSTALL_LOCK = true
SECRET_KEY = {secrets.token_hex(32)}
[service]
DISABLE_REGISTRATION = true
[repository]
FORCE_PRIVATE = true
[webhook]
ALLOWED_HOST_LIST = none
""", args.forgejo_user)
        command = proc_as(args.forgejo_user, args.forgejo, "--work-path", state, "--config", config, home=state)
        forgejo = broker = None
        try:
            forgejo = serve(*command, "web", logfile=work / "forgejo.log")
            ctx = ssl.create_default_context(cafile=ca)

            def api(path, method="GET", body=None, auth=None, expect=200):
                headers = {"Accept": "application/json"}
                if auth:
                    headers["Authorization"] = auth
                if body is not None:
                    headers["Content-Type"] = "application/json"
                req = urllib.request.Request(SERVER.rstrip("/") + "/api/v1" + path, method=method, headers=headers,
                                             data=None if body is None else json.dumps(body).encode())
                try:
                    with urllib.request.urlopen(req, context=ctx, timeout=4) as response:
                        raw = response.read()
                        status = response.status
                except urllib.error.HTTPError as error:
                    status, raw = error.code, error.read()
                if status != expect:
                    raise RuntimeError(f"Forgejo {method} {path}: expected {expect}, got {status}")
                return json.loads(raw) if raw else None

            for _ in range(60):
                try:
                    api("/version")
                    break
                except OSError:
                    if forgejo.poll() is not None:
                        raise RuntimeError(f"Isolated Forgejo exited ({forgejo.returncode})")
                    time.sleep(0.25)
            else:
                raise RuntimeError("Isolated Forgejo did not start")
            ap = secrets.token_urlsafe(27)
            admin_login = "fixture-admin"
            create = subprocess.run([*command, "admin", "user", "create", "--username", admin_login, "--password", ap,
                                     "--email", f"{admin_login}@fixture.invalid", "--admin", "--must-change-password=false"],
                                    text=True, capture_output=True, timeout=15)
            if create.returncode:
                raise RuntimeError(f"Isolated Forgejo admin creation failed ({create.returncode})")
            admin = basic(admin_login, ap)
            private(office / "admin.json", {"isolated": True, "server": SERVER, "username": admin_login, "password": ap},
                    args.office_user)

            def account(name):
                password = secrets.token_urlsafe(24)
                api("/admin/users", "POST", {"username": name, "email": f"{name}@fixture.invalid",
                                              "password": password, "must_change_password": False},
                    auth=admin, expect=201)
                return basic(name, password)

            owner, tracker = account("office-owner"), account("office-controller")
            for actor in ("office-chief", "office-editor"):
                account(actor)
            org, repo = "shared-office", "documentation"
            api("/orgs", "POST", {"username": org, "visibility": "private"}, auth=owner, expect=201)

            def repository(name):
                return api(f"/orgs/{org}/repos", "POST", {"name": name, "private": True, "auto_init": True,
                                                         "default_branch": "main"}, auth=owner, expect=201)

            doc, marketing = repository(repo), repository("marketing")
            prefix = f"/repos/{org}/{repo}"
            before_marketing = api(f"/repos/{org}/marketing/branches/main", auth=owner)["commit"]["id"]
            for actor in ("office-controller", "office-chief", "office-editor"):
                api(prefix + f"/collaborators/{actor}", "PUT", {"permission": "write"}, auth=owner, expect=204)
            owners = [team for team in api(prefix + "/teams", auth=owner) if team["name"] == "Owners"]
            assert len(owners) == 1
            api(prefix + "/branch_protections", "POST", {
                "branch_name": "main", "rule_name": "main", "enable_push": False, "enable_merge_whitelist": True,
                "merge_whitelist_usernames": ["office-chief"], "apply_to_admins": True, "required_approvals": 1,
                "enable_approvals_whitelist": True, "approvals_whitelist_username": ["office-chief"],
                "dismiss_stale_approvals": True, "block_on_rejected_reviews": True, "block_on_outdated_branch": True,
            }, auth=owner, expect=201)
            api(prefix + "/branch_protections", "POST", {
                "branch_name": "aop-control", "rule_name": "aop-control", "enable_push": True,
                "enable_push_whitelist": True, "push_whitelist_usernames": ["office-controller"],
                "enable_merge_whitelist": True, "merge_whitelist_usernames": ["office-controller"],
                "apply_to_admins": True,
            }, auth=owner, expect=201)
            for label in ("phase:intake", "phase:writing", "phase:analysis", "phase:editing", "phase:approval",
                          "phase:publication", "blocked", "manual-tag"):
                api(prefix + "/labels", "POST", {"name": label, "color": "335588"}, auth=owner, expect=201)
            audit_token = api("/users/office-owner/tokens", "POST", {
                "name": "audit", "scopes": ["read:user", "read:organization", "read:repository"],
            }, auth=owner, expect=201)["sha1"]
            tracker_token = api("/users/office-controller/tokens", "POST", {
                "name": "controller", "scopes": ["write:repository", "write:issue"],
                "repositories": [{"owner": org, "name": repo}],
            }, auth=tracker, expect=201)["sha1"]
            visible = api("/user/repos?limit=2", auth="token " + audit_token)
            assert {r["id"] for r in visible} == {doc["id"], marketing["id"]}
            api(f"/repos/{org}/marketing", auth="token " + tracker_token, expect=404)
            token_file, audit_conf, sock = credentials / "token", credentials / "configuration.json", audit / "forgejo.sock"
            private(token_file, audit_token, args.audit_user)
            private(audit_conf, {"version": 1, "server": SERVER, "repository": doc["full_name"],
                                 "repositoryId": doc["id"], "ownersTeamId": owners[0]["id"],
                                 "tokenFile": str(token_file), "caFile": str(ca)}, args.audit_user)
            audit_uid = pwd.getpwnam(args.audit_user).pw_uid
            app_uid = pwd.getpwnam(args.office_user)
            audit_args = ["setpriv", "--reuid", str(audit_uid), "--regid", str(app_uid.pw_gid), "--clear-groups",
                          "/usr/bin/python3", "-B", str(root / "forgejo-audit/server.py"), "--config", str(audit_conf),
                          "--socket", str(sock)]
            broker = serve(*audit_args, logfile=work / "audit.log")
            for _ in range(40):
                if sock.is_socket():
                    break
                if broker.poll() is not None:
                    raise RuntimeError("Isolated audit broker failed to start")
                time.sleep(0.1)
            else:
                raise RuntimeError("Isolated audit broker did not start")
            case = office / "scope.json"
            private(case, {"isolated": True, "server": SERVER, "repository": doc["full_name"], "repositoryId": doc["id"],
                           "owner": org, "marketing": marketing["full_name"], "token": tracker_token,
                           "socket": str(sock), "uid": audit_uid, "auditTokenFile": str(token_file)}, args.office_user)
            validator = wiki_pins(work, root / "publisher/validate-wiki.py")
            subprocess.run([*proc_as(args.office_user, "env", f"NODE_EXTRA_CA_CERTS={ca}", "AOP_LIVE_SCOPE=" + str(case),
                                     "AOP_REQUEST_TEST_FORGEJO_ADMIN=" + str(office / "admin.json"),
                                     f"AOP_REQUEST_TEST_WIKI_FIXTURE={validator}",
                                     f"AOP_REQUEST_TEST_RECEIVER={root / 'publisher/receiver.py'}",
                                     args.node, "--test", str(root / "tests/office-production-scope-live.test.js"),
                                     str(root / "tests/documentation-forgejo.test.js"), home=office)],
                           cwd=root, check=True, timeout=255)
            subprocess.run(["python3", "-B", root / "forgejo-audit/test-server.py"], check=True, timeout=15)
            after = api(f"/repos/{org}/marketing/branches/main", auth=owner)["commit"]["id"]
            assert before_marketing == after and not api(f"/repos/{org}/marketing/issues", auth=owner)
            print("Isolated Forgejo: sibling repository unchanged; transient users, tokens, sockets and DB removed on exit")
        finally:
            stop(broker)
            stop(forgejo)


if __name__ == "__main__":
    main()
