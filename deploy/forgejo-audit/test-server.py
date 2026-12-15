import importlib.util
from pathlib import Path
import unittest


spec = importlib.util.spec_from_file_location("forgejo_audit", Path(__file__).with_name("server.py"))
audit_module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit_module)


class AuditTest(unittest.TestCase):
    def setUp(self):
        self.repo = "/api/v1/repos/offices/documents"
        self.other = "/api/v1/repos/offices/marketing"
        self.config = {
            "version": 1, "server": "https://forgejo.example/", "repository": "offices/documents",
            "repositoryId": 7, "ownersTeamId": 9, "tokenFile": "/unused", "caFile": "/unused",
        }
        self.calls = []
        self.data = {
            self.repo: {"id": 7, "private": True, "full_name": "offices/documents",
                        "default_branch": "main", "owner": {"login": "offices", "email": "not-returned"}},
            self.repo + "/teams?limit=50": [{"id": 9, "name": "Owners", "description": "not-returned"}],
            "/api/v1/teams/9/members?limit=50": [{"login": "owner", "is_admin": False, "email": "not-returned"}],
            self.repo + "/branch_protections": [{"rule_name": "main", "apply_to_admins": True}],
        }
        self.service = audit_module.RepositoryAudit(self.config, self.fetch)

    def fetch(self, endpoint):
        self.calls.append(endpoint)
        return self.data[endpoint]

    def test_exact_repository_and_metadata_only(self):
        self.assertEqual(self.service.read("/scope")[1]["repositoryId"], 7)
        self.assertEqual(self.service.read(self.repo)[1]["owner"], {"login": "offices"})
        self.assertEqual(self.service.read("/api/v1/teams/9/members?limit=50"),
                         (200, [{"login": "owner", "is_admin": False}]))
        for endpoint in (self.other, self.other + "/branch_protections", self.repo + "/contents",
                         self.repo + "/issues", self.repo + "/branch_protections?extra=1",
                         "/api/v1/user/repos?limit=2", "/api/v1/teams/10/members?limit=50",
                         self.repo + "/collaborators/%2e%2e/permission",
                         self.repo + "/../marketing/branch_protections"):
            self.assertEqual(self.service.read(endpoint)[0], 404, endpoint)
        self.assertEqual(self.calls, [self.repo, "/api/v1/teams/9/members?limit=50"])

    def test_repository_identity_is_not_inferred_from_its_name(self):
        self.data[self.repo]["id"] = 17
        self.assertEqual(self.service.read(self.repo)[0], 503)

    def test_refuses_a_redirecting_or_rebound_origin(self):
        for server in ("http://forgejo.example/", "https://user@forgejo.example/",
                       "https://forgejo.example/another-path", "https://forgejo.example/?query=x"):
            with self.assertRaises(ValueError):
                audit_module.RepositoryAudit({**self.config, "server": server}, self.fetch)


if __name__ == "__main__":
    unittest.main()
