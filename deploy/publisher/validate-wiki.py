#!/usr/bin/env python3
"""Compare the pinned wiki checkers on the original and proposed Git trees."""
import argparse
import base64
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import types


TOOLS = "99_Controllo/strumenti/"
CHECKS = (
    ("wiki.py", ("validate",)),
    ("verifica_metodo.py", ()),
    ("verifica_documenti.py", ()),
)
PINS = {TOOLS + name for name, _ in CHECKS} | {
    TOOLS + "contratto_documentale.json", TOOLS + "legacy_documenti.json",
}
SHA = re.compile(r"(?:[a-f0-9]{40}|[a-f0-9]{64})\Z")
REGISTRY = "99_Controllo/evidenze/fonti.json"
REGISTRY_LIMIT = 4_194_304
ENV = {"PATH": "/usr/bin:/bin", "LC_ALL": "C.UTF-8", "HOME": "/nonexistent",
       "GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null", "GIT_TERMINAL_PROMPT": "0"}


def git(*args):
    p = subprocess.run(["git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", *args],
                       env=ENV, capture_output=True, timeout=30)
    if p.returncode:
        raise ValueError("Git validation snapshot unavailable")
    return p.stdout


def snapshot(root, objects, sha):
    root.mkdir(mode=0o700)
    git("-C", str(root), "init", "-q")
    (root / ".git/objects/info/alternates").write_text(str(objects) + "\n", encoding="utf-8")
    git("-C", str(root), "checkout", "--detach", "--quiet", sha)
    if git("-C", str(root), "rev-parse", "HEAD").decode().strip() != sha:
        raise ValueError("Git validation snapshot is not the selected commit")


def check_tree(tree, pins, changed):
    for relative, expected in pins.items():
        file = tree / relative
        if file.resolve() != file or not file.is_file() or hashlib.sha256(file.read_bytes()).hexdigest() != expected:
            raise ValueError("Pinned wiki checker or checker baseline has changed")
    results = {}
    for name, args in CHECKS:
        command = ["/usr/bin/python3", "-I", "-B", str(tree / TOOLS / name), *args, "--vault", str(tree)]
        if name == "verifica_documenti.py" and changed:
            command.extend(("--changed", "--paths", *changed))
        p = subprocess.run(command, cwd=tree, env=ENV, text=True, capture_output=True, timeout=30)
        if p.returncode not in (0, 1) or len(p.stdout) > 524_288:
            raise ValueError("Wiki checker unavailable")
        report = json.loads(p.stdout)
        errors = report.get("errors", report.get("errori"))
        if (not isinstance(errors, list) or not all(isinstance(s, str) for s in errors)
                or report.get("execution_error") or (p.returncode == 0) != (not errors)):
            raise ValueError("Unexpected wiki checker report")
        results[name] = Counter(e.replace(str(tree), "<vault>") for e in errors)
    return results


def compare(original, proposed, changed):
    checks = []
    for name, before in original.items():
        fresh = proposed[name] - before
        # Return diagnostics on the proposed files only. Other wiki text can be sensitive.
        messages = [
            s[:300] if any(s.startswith(path + ":") or s == "Pagina orfana: " + path for path in changed)
            else "Finding ID " + hashlib.sha256(s.encode()).hexdigest()[:16]
            for s in sorted(fresh)[:8]
        ]
        checks.append({"name": name, "baseline": before.total(), "newFindings": fresh.total(), "messages": messages})
    return {"passed": all(check["newFindings"] == 0 for check in checks), "checks": checks}


def checked_store(job, pins):
    if set(pins) != PINS:
        raise ValueError("Invalid wiki checker inventory")
    if not all(re.fullmatch(r"[a-f0-9]{64}", digest) for digest in pins.values()):
        raise ValueError("Invalid wiki checker pin")
    directory = Path(job["directory"])
    if (not directory.is_absolute() or directory.resolve() != directory or directory.name != "documents.git"
            or directory.parent.name != "requests" or not directory.is_dir()
            or directory.stat().st_uid != os.getuid() or directory.stat().st_mode & 0o077):
        raise ValueError("Expected the private Office Git store")
    objects = directory / "objects"
    if objects.resolve() != objects or not objects.is_dir():
        raise ValueError("Expected the private Office Git objects")
    if not SHA.fullmatch(job["base"]):
        raise ValueError("Invalid wiki validation commit")
    return directory, objects


def strict_object(rows):
    result = {}
    for key, value in rows:
        if key in result:
            raise ValueError("Duplicate JSON member")
        result[key] = value
    return result


DECODER = json.JSONDecoder(object_pairs_hook=strict_object)


def spaces(text, at):
    while at < len(text) and text[at] in " \t\r\n":
        at += 1
    return at


def members(text, start):
    at = spaces(text, start)
    if text[at] != "{":
        raise ValueError("Expected JSON object")
    at = spaces(text, at + 1)
    while text[at] != "}":
        key, end = DECODER.raw_decode(text, at)
        colon = spaces(text, end)
        if text[colon] != ":":
            raise ValueError("Invalid JSON member")
        value_at = spaces(text, colon + 1)
        value, end = DECODER.raw_decode(text, value_at)
        yield key, value, value_at, end
        at = spaces(text, end)
        if text[at] == "}":
            break
        if text[at] != ",":
            raise ValueError("Invalid JSON separator")
        at = spaces(text, at + 1)


def replace_pages(raw, desired):
    text = raw.decode("utf-8-sig")
    expected = DECODER.decode(text)
    source_start = next(at for key, _, at, _ in members(text, 0) if key == "sources")
    if text[source_start] != "[":
        raise ValueError("Invalid registry source array")
    at = spaces(text, source_start + 1)
    replacements = []
    seen = set()
    while text[at] != "]":
        data, end = DECODER.raw_decode(text, at)
        source = data["id"]
        if source in seen:
            raise ValueError("Duplicate registry source")
        seen.add(source)
        if source in desired and data["pages"] != desired[source]:
            start, until = next((left, right) for name, _, left, right in members(text, at) if name == "pages")
            line = text[text.rfind("\n", 0, start) + 1:start]
            padding = len(line) - len(line.lstrip(" "))
            newline = "\r\n" if "\r\n" in text else "\n"
            items = [json.dumps(name, ensure_ascii=False) for name in desired[source]]
            result = "[]" if not items else "[" + newline + ("," + newline).join(
                " " * (padding + 2) + item for item in items) + newline + " " * padding + "]"
            replacements.append((start, until, result))
        at = spaces(text, end)
        if text[at] == "]":
            break
        if text[at] != ",":
            raise ValueError("Invalid registry source separator")
        at = spaces(text, at + 1)
    if set(desired) - seen:
        raise ValueError("Unknown source reference")
    for start, end, result in reversed(replacements):
        text = text[:start] + result + text[end:]
    for row in expected["sources"]:
        if row["id"] in desired:
            row["pages"] = desired[row["id"]]
    if DECODER.decode(text) != expected:
        raise ValueError("Registry transformation modified other values")
    return (b"\xef\xbb\xbf" if raw.startswith(b"\xef\xbb\xbf") else b"") + text.encode()


def md_path(name):
    return (isinstance(name, str) and name.endswith(".md") and not name.startswith(("/", ".", "-"))
            and all(part not in ("", ".", "..") for part in name.split("/")))


def derive(job, pins):
    if set(job) not in ({"directory", "base", "files"}, {"directory", "base", "files", "sourceIds"}):
        raise ValueError("Invalid registry derivation")
    restricted = job.get("sourceIds")
    if "sourceIds" in job and (not isinstance(restricted, list) or not 1 <= len(restricted) <= 64
            or not all(isinstance(s, str) and re.fullmatch(r"[A-Za-z0-9._-]{1,80}", s) for s in restricted)
            or len(set(restricted)) != len(restricted)):
        raise ValueError("Invalid registry source scope")
    directory, _ = checked_store(job, pins)
    base = job["base"]
    files = job["files"]
    if not isinstance(files, list) or not 1 <= len(files) <= 32:
        raise ValueError("Invalid Markdown derivation inventory")
    parser_path = TOOLS + "wiki.py"
    code = git("--git-dir", str(directory), "show", base + ":" + parser_path)
    if hashlib.sha256(code).hexdigest() != pins[parser_path]:
        raise ValueError("Wiki parser does not match the approved pin")
    core = types.ModuleType("pinned_wiki")
    core.__file__ = str(directory.parent / "pinned" / parser_path)
    exec(compile(code, core.__file__, "exec"), core.__dict__)
    original = git("--git-dir", str(directory), "show", base + ":" + REGISTRY)
    if len(original) > REGISTRY_LIMIT:
        raise ValueError("Source registry exceeds the configured bound")
    registry = DECODER.decode(original.decode("utf-8-sig"))
    records = {row["id"]: row for row in registry["sources"]}
    if len(records) != len(registry["sources"]):
        raise ValueError("Duplicate registry source")
    desired = {}
    seen = set()
    for item in files:
        if set(item) != {"path", "operation", "content"} or not md_path(item["path"]) or item["path"] in seen:
            raise ValueError("Invalid proposed Markdown path")
        relative = item["path"]
        seen.add(relative)
        metadata, _ = core.frontmatter(item["content"])
        if metadata["tipo"] in ("fonte", "estratto"):
            raise ValueError("A source or excerpt may not be changed by documentation intake")
        refs = set(metadata["fonti"])
        if refs - set(records):
            raise ValueError("Unknown source reference")
        for source, row in records.items():
            pages = desired.get(source, row["pages"])
            if source in refs and relative not in pages:
                desired[source] = [*pages, relative]
            elif source not in refs and relative in pages:
                desired[source] = [page for page in pages if page != relative]
    if restricted is not None and set(desired) - set(restricted):
        raise ValueError("Registry backlink not authorized for this source")
    if not desired:
        return {"changed": False}
    result = replace_pages(original, desired)
    if len(result) > REGISTRY_LIMIT:
        raise ValueError("Source registry exceeds the configured bound")
    return {"changed": True, "size": len(result), "before": hashlib.sha256(original).hexdigest(),
            "after": hashlib.sha256(result).hexdigest(), "content": base64.b64encode(result).decode("ascii")}


def verify(job, pins):
    if set(job) != {"directory", "base", "sha", "files"}:
        raise ValueError("Invalid wiki validation input")
    directory, objects = checked_store(job, pins)
    base, proposed = job["base"], job["sha"]
    if not SHA.fullmatch(proposed) or base == proposed:
        raise ValueError("Invalid wiki validation commit")
    files = job["files"]
    if (not isinstance(files, list) or not 1 <= len(files) <= 33 or len(set(files)) != len(files)
            or not all(md_path(name) or name == REGISTRY for name in files)):
        raise ValueError("Invalid wiki validation file list")
    git("--git-dir", str(directory), "merge-base", "--is-ancestor", base, proposed)
    listed = git("--git-dir", str(directory), "diff", "--name-only", "--no-renames", "-z", base, proposed)
    if {name for name in listed.decode("utf-8").split("\0") if name} != set(files):
        raise ValueError("Wiki validation file list differs from the Git diff")
    with tempfile.TemporaryDirectory(prefix="document-check-", dir=directory.parent) as temp:
        job_root = Path(temp)
        base_tree, next_tree = job_root / "base", job_root / "proposed"
        snapshot(base_tree, objects, base)
        snapshot(next_tree, objects, proposed)
        changed = [name for name in files if name != REGISTRY]
        return compare(check_tree(base_tree, pins, []), check_tree(next_tree, pins, changed), changed)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pins", type=Path, required=True)
    parser.add_argument("--derive", action="store_true")
    args = parser.parse_args()
    os.umask(0o077)
    try:
        limit = 28_000_000 if args.derive else 65_536
        payload = sys.stdin.buffer.read(limit + 1)
        if len(payload) > limit or os.getuid() == 0:
            raise ValueError("Non-root bounded input required")
        operation = derive if args.derive else verify
        print(json.dumps(operation(json.loads(payload), json.loads(args.pins.read_bytes())), ensure_ascii=True))
    except (OSError, ValueError, TypeError, KeyError, StopIteration, subprocess.SubprocessError):
        raise SystemExit(1)
