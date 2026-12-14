"""Internal validator protocol v1. No repository imports, config or executables."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import wiki
import verifica_metodo
import verifica_documenti


def snapshot(stream, root):
    # The backend sends only committed regular blobs, without the .git directory.
    header = json.loads(stream.readline(8388608))
    if header["version"] != 1 or len(header["tree"]) > 25000:
        raise ValueError()
    total = 0
    for name, sha in header["tree"]:
        path = Path(name)
        if path.is_absolute() or path.as_posix() != name or ".." in path.parts or ".git" in path.parts or "\\" in name:
            raise ValueError()
        oid, kind, size = stream.readline(120).split()
        size = int(size)
        total += size
        if oid.decode() != sha or kind != b"blob" or not 0 <= size <= 33554432 or total > 201326592:
            raise ValueError()
        raw = stream.read(size)
        if len(raw) != size or stream.read(1) != b"\n" or hashlib.sha1(b"blob %d\0" % size + raw).hexdigest() != sha:
            raise ValueError()
        dest = root / path
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("xb") as file:
            file.write(raw)
    if stream.read(1):
        raise ValueError()
    return header


def run(root, header):
    checks = {
        "wiki": lambda: wiki.validate(root)[0],
        "method": lambda: verifica_metodo.check(root),
        # Equivalent of --changed against the exact base and proposed tree.
        "documents": lambda: verifica_documenti.run(root, paths=header["changed"]),
    }
    results = []
    for key in header["checks"]:
        try:
            report = checks[key]()
            errors = report["errors"]
            if report["passed"] != (not errors):
                raise ValueError()
            # No arbitrary diagnostic text from the private snapshot.
            issues = []
            for error in errors[:20]:
                code = next((code for pattern, code in (
                    ("dipendenze pages/fonti", "SOURCE_BACKLINK"),
                    ("citazione", "CITATION"), ("link assente", "LINK"),
                    ("fonte sconosciuta", "SOURCE"), ("sezione assente", "SECTION"),
                    ("estratto", "EXCERPT"), ("orfana", "ORPHAN"),
                    ("duplicat", "DUPLICATE"), ("schema", "SCHEMA"),
                ) if pattern in error), "RULE")
                issues.append({"rule": code, "document": next((i for i, name in enumerate(header["changed"]) if error.startswith(name + ":")), None)})
            results.append(dict(id=key, status="FAILED" if errors else "PASSED", errors=len(errors), warnings=0, issues=issues))
        except Exception:
            results.append(dict(id=key, status="ERROR", errors=0, warnings=0, issues=[]))
    return results


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as work:
        root = Path(work)
        print(json.dumps(run(root, snapshot(sys.stdin.buffer, root))))
