import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


spec = importlib.util.spec_from_file_location("validate_wiki", Path(__file__).with_name("validate-wiki.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class WikiValidationTest(unittest.TestCase):
    @unittest.skipIf(not hasattr(os, "getuid") or os.getuid() == 0, "Non-root Linux fixture")
    def test_nine_updates_with_scoped_sources(self):
        # Same LF-only frontmatter parser as the synthetic Forgejo test.
        with tempfile.TemporaryDirectory(prefix="wiki-nine-") as name:
            root = Path(name)
            work = root / "writer"
            work.mkdir(mode=0o700)
            repo = root / "requests/documents.git"
            repo.parent.mkdir(mode=0o700)
            parser = """import json
def frontmatter(text):
    header, body = text[4:].split('\\n---\\n', 1)
    return {key: json.loads(value) for key, value in (line.split(':', 1) for line in header.splitlines())}, body
"""
            (work / module.TOOLS).mkdir(parents=True)
            pins = {}
            for entry in module.PINS:
                body = parser if entry.endswith('/wiki.py') else '{}'
                (work / entry).write_bytes(body.encode())
                pins[entry] = hashlib.sha256(body.encode()).hexdigest()
            pinfile = root / "pins.json"
            pinfile.write_text(json.dumps(pins))
            registry = work / module.REGISTRY
            registry.parent.mkdir(parents=True)
            untouched = {"id": "restricted", "pages": ["private.md"]}
            registry.write_text(json.dumps({"sources": [{"id": "S1", "pages": []}, untouched]}))
            pages = []
            for n in range(9):
                path = f"doc-{n}.md"
                (work / path).write_text("before\n")
                pages.append({"operation": "update", "path": path,
                              "content": '---\ntipo: "procedura"\nfonti: ["S1"]\n---\n# Pagina à\n'})
            def git(*args):
                return module.git("-C", str(work), *args).decode().strip()
            git("init", "-q")
            git("add", ".")
            git("-c", "user.name=Fixture", "-c", "user.email=fixture@localhost", "commit", "-qm", "base")
            git("clone", "--bare", "--no-hardlinks", str(work), str(repo))
            repo.chmod(0o700)
            job = {"directory": str(repo), "base": git("rev-parse", "HEAD"), "files": pages, "sourceIds": ["S1"]}
            def invoke():
                return subprocess.run(["/usr/bin/python3", "-I", "-B", module.__file__, "--derive",
                                       "--pins", str(pinfile)], env=module.ENV, capture_output=True,
                                      input=json.dumps(job).encode(), timeout=10)
            valid = invoke()
            self.assertEqual(valid.returncode, 0)
            output = json.loads(base64.b64decode(json.loads(valid.stdout)["content"]))
            self.assertEqual(output["sources"][0]["pages"], [p["path"] for p in pages])
            self.assertEqual(output["sources"][1], untouched)
            last = pages[-1]
            original = last["content"]
            last["content"] = original.replace("\n", "\r\n")
            converted = invoke()
            self.assertEqual(converted.returncode, 0)
            self.assertEqual(converted.stdout, valid.stdout)
            for bad, code in [(original.replace("S1", "restricted"), 25),
                              (original.replace("S1", "unknown"), 24),
                              (original.replace('["S1"]', '"S1"'), 23),
                              (original.replace("tipo:", "typo:"), 23),
                              (original.replace("procedura", "fonte"), 26)]:
                last["content"] = bad
                denied = invoke()
                self.assertEqual(denied.returncode, code)
                self.assertEqual(denied.stderr + denied.stdout, b"")

    def test_derivation_preserves_unrelated_fields_and_text(self):
        baseline = (b'{\r\n  "version": 1,\r\n  "sources": [\r\n'
                    b'    {"id": "safe", "excerpt": "unchanged", "pages": ["old.md"]},\r\n'
                    b'    {"id": "other", "pages": [ "untouched.md" ]}\r\n  ]\r\n}\r\n')
        changed = module.replace_pages(baseline, {"safe": ["old.md", "new.md"]})
        record = json.loads(changed)
        self.assertEqual(record["sources"][0]["pages"], ["old.md", "new.md"])
        self.assertIn(b'{"id": "other", "pages": [ "untouched.md" ]}\r\n', changed)
        self.assertIn(b'"excerpt": "unchanged"', changed)
        self.assertEqual(module.replace_pages(baseline, {"safe": ["old.md"]}), baseline)
        with self.assertRaisesRegex(ValueError, "Unknown"):
            module.replace_pages(baseline, {"unknown": ["new.md"]})
        with self.assertRaisesRegex(ValueError, "Duplicate"):
            module.replace_pages(b'{"sources": [], "sources": []}', {})

    @unittest.skipIf(not hasattr(os, "getuid") or os.getuid() == 0, "Test needs a non-root Linux Git store")
    def test_baseline_is_kept_new_findings_block_and_tools_are_pinned(self):
        with tempfile.TemporaryDirectory(prefix="wiki-check-fixture-") as name:
            root = Path(name)
            work, requests = root / "writer", root / "requests"
            work.mkdir(mode=0o700)
            requests.mkdir(mode=0o700)
            objects = requests / "documents.git"

            def git(*args):
                return subprocess.check_output(["git", "-C", str(work), *args], env=module.ENV, text=True).strip()

            git("init", "-q", "-b", "main")
            git("config", "user.name", "Fixture")
            git("config", "user.email", "fixture@localhost")
            (work / module.TOOLS).mkdir(parents=True)
            sample = """from pathlib import Path
import json, sys
if Path(__file__).name == "verifica_documenti.py" and sys.argv[-3:] != ["--changed", "--paths", "test.md"]:
    raise SystemExit(3)
findings=['Existing issue']
if (Path.cwd() / 'test.md').read_text() == 'bad':
    findings.append('test.md: new error')
print(json.dumps({'errors': findings}))
raise SystemExit(1)
"""
            parser = """def frontmatter(text):
    metadata = json.loads(text)
    return metadata, ''
"""
            for entry in module.PINS:
                body = sample if entry.endswith(".py") else "{}"
                if entry.endswith("/wiki.py"):
                    split = body.index("findings=")
                    body = body[:split] + parser + "if __name__ == '__main__':\n" + "\n".join(
                        "    " + line for line in body[split:].splitlines()) + "\n"
                (work / entry).write_text(body, encoding="utf-8")
            registry = work / module.REGISTRY
            registry.parent.mkdir(parents=True)
            registry.write_text('{"sources":[{"id":"S1","pages":[]},{"id":"S2","pages":["test.md","old.md"]}]}')
            pins = {entry: hashlib.sha256((work / entry).read_bytes()).hexdigest() for entry in module.PINS}
            note = work / "test.md"
            note.write_text("original")
            git("add", ".")
            git("commit", "-qm", "Synthetic baseline")
            base = git("rev-parse", "HEAD")
            note.write_text("pass")
            git("commit", "-qam", "Synthetic valid change")
            accepted = git("rev-parse", "HEAD")
            note.write_text("bad")
            git("commit", "-qam", "Synthetic new finding")
            rejected = git("rev-parse", "HEAD")
            git("clone", "--bare", "--no-hardlinks", str(work), str(objects))
            objects.chmod(0o700)
            job = {"directory": str(objects), "base": base, "sha": accepted, "files": ["test.md"]}
            green = module.verify(job, pins)
            self.assertTrue(green["passed"])
            self.assertEqual([x["baseline"] for x in green["checks"]], [1, 1, 1])
            red = module.verify({**job, "sha": rejected}, pins)
            self.assertFalse(red["passed"])
            self.assertTrue(all(x["messages"] == ["test.md: new error"] for x in red["checks"]))
            with self.assertRaisesRegex(ValueError, "Pinned wiki checker"):
                module.verify(job, {**pins, module.TOOLS + "wiki.py": "0" * 64})
            with self.assertRaisesRegex(ValueError, "diff"):
                module.verify({**job, "files": ["wrong.md"]}, pins)
            files = [{"path": "test.md", "operation": "update", "content": '{"tipo":"procedura","fonti":["S1"]}'}]
            result = module.derive({"directory": str(objects), "base": base, "files": files}, pins)
            expected = {"sources": [{"id": "S1", "pages": ["test.md"]}, {"id": "S2", "pages": ["old.md"]}]}
            self.assertEqual(json.loads(base64.b64decode(result["content"])), expected)
            self.assertEqual(result["before"], hashlib.sha256(registry.read_bytes()).hexdigest())
            with self.assertRaisesRegex(ValueError, "not authorized"):
                module.derive({"directory": str(objects), "base": base, "files": files, "sourceIds": ["S1"]}, pins)
            self.assertEqual(module.derive({"directory": str(objects), "base": base, "files": files,
                                            "sourceIds": ["S1", "S2"]}, pins), result)
            files[0]["content"] = '{"tipo":"fonte","fonti":["S1"]}'
            with self.assertRaisesRegex(ValueError, "source or excerpt"):
                module.derive({"directory": str(objects), "base": base, "files": files}, pins)
            self.assertEqual([p.name for p in requests.iterdir()], ["documents.git"])


if __name__ == "__main__":
    unittest.main()
