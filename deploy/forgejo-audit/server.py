#!/usr/bin/env python3
"""Unix-only Forgejo metadata audit for one preconfigured repository."""
import argparse
import http.server
import json
import os
from pathlib import Path
import re
import socketserver
import ssl
import stat
import urllib.error
import urllib.parse
import urllib.request


LIMIT = 262_144
SLUG = r"[A-Za-z0-9][A-Za-z0-9_.-]{0,99}"
USER = ("login", "is_admin")
TEAM = ("id", "name", "includes_all_repositories", "can_create_org_repo", "permission", "units_map")
BRANCH = (
    "rule_name", "branch_name", "enable_push", "enable_push_whitelist", "apply_to_admins",
    "enable_merge_whitelist", "merge_whitelist_usernames", "merge_whitelist_teams", "required_approvals",
    "enable_approvals_whitelist", "approvals_whitelist_username", "approvals_whitelist_teams",
    "dismiss_stale_approvals", "block_on_rejected_reviews", "block_on_outdated_branch",
    "push_whitelist_usernames", "push_whitelist_teams", "push_whitelist_deploy_keys",
)


def subset(value, keys):
    if not isinstance(value, dict):
        raise ValueError("Unexpected provider record")
    return {key: value[key] for key in keys if key in value}


def rows(value, keys):
    if not isinstance(value, list):
        raise ValueError("Unexpected provider list")
    return [subset(entry, keys) for entry in value]


def private_read(file):
    path = Path(file)
    if not path.is_absolute() or path.resolve(strict=True) != path:
        raise ValueError("Expected an absolute private file")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid not in (0, os.getuid()) or info.st_mode & 0o077:
            raise ValueError("Expected a private file")
        raw = stream.read(LIMIT + 1)
        if len(raw) > LIMIT:
            raise ValueError("Private file too large")
        return raw


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class RepositoryAudit:
    def __init__(self, config, fetch=None):
        expected = {"version", "server", "repository", "repositoryId", "ownersTeamId", "tokenFile", "caFile"}
        if set(config) != expected or config["version"] != 1:
            raise ValueError("Invalid audit configuration")
        server = urllib.parse.urlsplit(config["server"])
        if (server.scheme != "https" or not server.hostname or server.username or server.password or
                server.query or server.fragment or server.path != "/"):
            raise ValueError("Expected the pinned HTTPS Forgejo origin")
        repository = config["repository"]
        if not re.fullmatch(SLUG + "/" + SLUG, repository):
            raise ValueError("Invalid repository")
        if any(type(config[k]) is not int or config[k] <= 0 for k in ("repositoryId", "ownersTeamId")):
            raise ValueError("Invalid audit identity")
        self.config = config
        self.base = "/api/v1/repos/" + repository
        owner = repository.split("/")[0]
        self.routes = {
            "/api/v1/user": lambda data: subset(data, USER),
            "/api/v1/orgs/" + owner: lambda data: subset(data, ("id",)),
            "/api/v1/teams/" + str(config["ownersTeamId"]) + "/members?limit=50": lambda data: rows(data, USER),
            self.base: self.repository,
            self.base + "/teams?limit=50": lambda data: rows(data, TEAM),
            self.base + "/collaborators?limit=50": lambda data: rows(data, USER),
            self.base + "/branch_protections": lambda data: rows(data, BRANCH),
        }
        self.permission = re.compile(re.escape(self.base) + "/collaborators/" + SLUG + "/permission")
        if fetch is None:
            context = ssl.create_default_context(cafile=config["caFile"])
            self.opener = urllib.request.build_opener(
                urllib.request.ProxyHandler({}), NoRedirect(), urllib.request.HTTPSHandler(context=context)
            )
        self.fetch = fetch or self.upstream

    def repository(self, value):
        repo = subset(value, ("id", "full_name", "private", "owner", "default_branch"))
        if repo.get("id") != self.config["repositoryId"] or repo.get("full_name") != self.config["repository"]:
            raise ValueError("Repository identity changed")
        repo["owner"] = subset(repo["owner"], USER)
        return repo

    def upstream(self, endpoint):
        token = private_read(self.config["tokenFile"]).decode("ascii").strip()
        if not re.fullmatch(r"[A-Za-z0-9_-]{20,128}", token):
            raise ValueError("Invalid audit credential")
        url = self.config["server"].rstrip("/") + endpoint
        request = urllib.request.Request(
            url, method="GET", headers={"Authorization": "token " + token, "Accept": "application/json"}
        )
        with self.opener.open(request, timeout=6) as response:
            data = response.read(LIMIT + 1)
            if len(data) > LIMIT:
                raise ValueError("Provider response too large")
            return json.loads(data)

    def read(self, endpoint):
        if endpoint == "/scope":
            return 200, {
                **{k: self.config[k] for k in ("version", "server", "repository", "repositoryId")},
                "mode": "repository-metadata-only",
            }
        reshape = self.routes.get(endpoint)
        if reshape is None and self.permission.fullmatch(endpoint):
            reshape = lambda data: subset(data, ("permission",))
        if reshape is None:
            return 404, {"error": "AUDIT_ENDPOINT_NOT_ALLOWED"}
        try:
            return 200, reshape(self.fetch(endpoint))
        except (OSError, ValueError, KeyError, TypeError):
            return 503, {"error": "AUDIT_PROVIDER_UNAVAILABLE"}


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def respond(self, status, value):
        raw = json.dumps(value, separators=(",", ":"), ensure_ascii=True).encode("ascii")
        if len(raw) > LIMIT:
            status, raw = 503, b'{"error":"AUDIT_RESPONSE_TOO_LARGE"}'
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if (self.headers.get("Transfer-Encoding") or self.headers.get("Content-Length", "0") != "0"
                or self.headers.get("Authorization")):
            self.respond(400, {"error": "INVALID_AUDIT_REQUEST"})
            return
        self.respond(*self.server.audit.read(self.path))

    def refuse(self):
        self.respond(405, {"error": "AUDIT_READ_ONLY"})

    do_HEAD = do_POST = do_PUT = do_PATCH = do_DELETE = do_OPTIONS = do_CONNECT = refuse


class Server(socketserver.UnixStreamServer):
    def __init__(self, file, audit):
        self.audit = audit
        super().__init__(str(file), Handler, bind_and_activate=False)
        try:
            self.server_bind()
            os.chmod(file, 0o660)
            self.server_activate()
        except BaseException:
            self.server_close()
            raise

    def get_request(self):
        connection, address = super().get_request()
        connection.settimeout(3)
        return connection, address

    def handle_error(self, *_):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--socket", type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    uid = os.getuid()
    parent = args.socket.parent
    directory = parent.lstat()
    if (uid == 0 or not args.socket.is_absolute() or parent.resolve() != parent or not stat.S_ISDIR(directory.st_mode)
            or directory.st_uid != uid or directory.st_mode & 0o022):
        raise SystemExit("Dedicated private audit runtime required")
    audit = RepositoryAudit(json.loads(private_read(args.config)))
    with Server(args.socket, audit) as server:
        try:
            server.serve_forever()
        finally:
            args.socket.unlink()


if __name__ == "__main__":
    main()
