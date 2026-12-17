"""Controlli documentali HomeLab: sola lettura, libreria standard Python."""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from urllib.parse import unquote

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))

def frontmatter(path):
    # The pinned derivation worker supplies the proposed text before there is a checkout.
    text = path.removeprefix("\ufeff") if isinstance(path, str) else path.read_text(encoding="utf-8-sig")
    parts = text.split("---", 2)
    if not text.startswith("---\n") or len(parts) < 3:
        raise ValueError("front matter assente")
    meta = {}
    for line in parts[1].strip().splitlines():
        key, separator, value = line.partition(":")
        if not separator or key in meta:
            raise ValueError("campo front matter non valido")
        meta[key.strip()] = json.loads(value.strip())
    return meta, parts[2]

def prose(text):
    result = []
    fence = None
    for line in text.splitlines():
        marker = re.match(r"^\s*([`]{3,}|~{3,})", line)
        if marker:
            token = marker.group(1)
            if fence is None:
                fence = token
            elif token[0] == fence[0] and len(token) >= len(fence):
                fence = None
            continue
        if fence is None:
            result.append(line)
    if fence is not None:
        raise ValueError("blocco letterale non chiuso")
    return "\n".join(result)

def root_path(vault, setting):
    value = setting["path"]
    return vault / value[2:] if value.startswith("./") else Path(value)

def status(vault):
    evidence = vault / "99_Controllo/evidenze"
    roots = load(evidence / "roots.json")["roots"]
    registry = load(evidence / "fonti.json")
    changed, missing, unavailable, candidates, companion_changes = [], [], [], [], []
    current_discovery = {}
    registered = {(s["root"], s["path"]) for s in registry["sources"]}
    for source in registry["sources"]:
        for item in source.get("companions", []):
            registered.add((source["root"], item["path"]))
    for name, setting in roots.items():
        directory = root_path(vault, setting)
        current_discovery[name] = {}
        if not directory.is_dir():
            unavailable.append(name)
            continue
        observed = set()
        for pattern in setting["patterns"]:
            observed.update(p for p in directory.glob(pattern) if p.is_file())
        for path in sorted(observed):
            relative = path.relative_to(directory).as_posix()
            current_discovery[name][relative] = digest(path)
            if (name, relative) not in registered:
                candidates.append({"root": name, "path": relative})
    for source in registry["sources"]:
        name = source["root"]
        path = root_path(vault, roots[name]) / source["path"]
        if not path.is_file():
            missing.append(source["id"])
        elif digest(path) != source["sha256"]:
            changed.append(source["id"])
        for item in source.get("companions", []):
            path = root_path(vault, roots[name]) / item["path"]
            if not path.is_file() or digest(path) != item["sha256"]:
                companion_changes.append({"source": source["id"], "path": item["path"]})
    discovery_differences = []
    for name, old in registry.get("discovery", {}).items():
        if name in unavailable:
            continue
        now = current_discovery.get(name, {})
        for path in sorted(set(old) | set(now)):
            if old.get(path) != now.get(path):
                discovery_differences.append({"root": name, "path": path})
    aligned = not any((changed, missing, unavailable, candidates, companion_changes, discovery_differences))
    code = 3 if unavailable else (0 if aligned else 2)
    return {"command": "status", "aligned": aligned, "registered_sources": len(registry["sources"]),
        "changed": changed, "missing": missing, "unavailable_roots": unavailable,
        "candidates": candidates, "companion_changes": companion_changes,
        "discovery_differences": discovery_differences, "backlog": len(candidates),
        "limits": ["Perimetro dei pattern configurati; nessuna scansione generale.",
            "Snapshot di servizi e Gestione credenziali richiedono una nuova osservazione live.",
            "Allineamento file distinto da integrazione semantica."], "exit_code": code}, code

def validate(vault):
    evidence = vault / "99_Controllo/evidenze"
    registry = load(evidence / "fonti.json")
    sources = {s["id"]: s for s in registry["sources"]}
    errors, pages, ids, incoming = [], {}, {}, {}
    if len(sources) != len(registry["sources"]):
        errors.append("ID fonte duplicato")
    baseline = load(evidence / "file_pre_esistenti.json")
    protection = load(evidence / "protezione_vault.json")
    if protection.get("baseline") != "99_Controllo/evidenze/file_pre_esistenti.json":
        errors.append("Riferimento baseline non riconosciuto")
    for relative, expected in baseline.items():
        path = vault / relative
        if not path.is_file() or digest(path) != expected:
            errors.append("File protetto cambiato/assente: " + relative)
    for path in sorted(vault.rglob("*.md")):
        relative = path.relative_to(vault).as_posix()
        if relative in baseline or path.name == "AGENTS.md":
            continue
        try:
            meta, body = frontmatter(path)
            required = {"id", "tipo", "stato", "aggiornato_il", "verificato_il", "fonti"}
            if not required.issubset(meta) or not isinstance(meta["fonti"], list):
                raise ValueError("campi obbligatori/fonti non validi")
            if not all(isinstance(meta[x], str) and meta[x] for x in required - {"fonti"}):
                raise ValueError("campi scalari non validi")
            if meta["id"] in ids:
                errors.append("ID pagina duplicato: " + meta["id"])
            ids[meta["id"]] = relative
            visible = prose(body)
            if len(re.findall(r"(?m)^# ", visible)) != 1:
                raise ValueError("H1 non univoco")
            for source_id in meta["fonti"]:
                if source_id not in sources:
                    errors.append(relative + ": fonte sconosciuta " + str(source_id))
            pages[relative] = {"meta": meta, "text": visible, "path": path}
            incoming[relative] = 0
        except (ValueError, KeyError, TypeError) as error:
            errors.append(relative + ": " + str(error))
    for relative, page in pages.items():
        links = []
        for target in re.findall(r"\[\[([^\]\n]+)\]\]", page["text"]):
            links.append((target.split("|", 1)[0], True))
        for target in re.findall(r"(?<!!)\[[^\]\n]+\]\(([^)\n]+)\)", page["text"]):
            links.append((target.strip().strip("<>"), False))
        for target, wiki in links:
            if re.match(r"^[A-Za-z][A-Za-z0-9+.-]*:", target):
                continue
            target, _, anchor = target.partition("#")
            if wiki:
                destination = vault / target if target else page["path"]
                if not destination.suffix:
                    destination = destination.with_suffix(".md")
            else:
                destination = page["path"].parent / unquote(target) if target else page["path"]
            destination = destination.resolve()
            if not destination.is_relative_to(vault.resolve()):
                errors.append(relative + ": link fuori vault")
                continue
            if not destination.is_file():
                errors.append(relative + ": link assente " + target)
                continue
            dest_relative = destination.relative_to(vault.resolve()).as_posix()
            if dest_relative in incoming and dest_relative != relative:
                incoming[dest_relative] += 1
            if anchor and destination.suffix == ".md":
                try:
                    headings = re.findall(r"(?m)^#{1,6}\s+(.+)$", prose(destination.read_text(encoding="utf-8-sig")))
                    if anchor not in headings:
                        errors.append(relative + ": sezione assente " + anchor)
                except ValueError:
                    errors.append(relative + ": destinazione con blocco letterale non valido")
    for relative, count in incoming.items():
        if count == 0 and relative != "Home.md":
            errors.append("Pagina orfana: " + relative)
    for source_id, source in sources.items():
        for key in ("card", "excerpt", "excerpt_sha256", "sha256", "pages", "reading_mode", "ranges", "line_count", "processed_on", "coverage_note"):
            if key not in source:
                errors.append(source_id + ": campo assente " + key)
        excerpt = vault / source.get("excerpt", "")
        if not excerpt.is_file() or digest(excerpt) != source.get("excerpt_sha256"):
            errors.append(source_id + ": integrita estratto fallita")
        if source.get("card") not in pages:
            errors.append(source_id + ": scheda assente")
        for item in source.get("history", []):
            path = vault / item["excerpt"]
            if not path.is_file() or digest(path) != item["excerpt_sha256"]:
                errors.append(source_id + ": storico estratti non integro")
        actual = {relative for relative, page in pages.items() if source_id in page["meta"]["fonti"] and page["meta"]["tipo"] not in ("fonte", "estratto")}
        if actual != set(source.get("pages", [])):
            errors.append(source_id + ": dipendenze pages/fonti non coerenti")
    code = 1 if errors else 0
    return {"command": "validate", "passed": not errors, "managed_pages": len(pages),
        "sources": len(sources), "protected_files": len(baseline), "errors": errors,
        "limits": ["Integrita/struttura, non verita semantica o collaudo dei servizi.",
            "Nessuna certificazione completa di date, stati o copertura dichiarata."],
        "exit_code": code}, code

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--vault", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("command", choices=("status", "validate"))
    args = parser.parse_args()
    try:
        report, code = (status if args.command == "status" else validate)(args.vault.resolve())
    except Exception as error:
        report, code = {"command": args.command, "error_type": type(error).__name__, "error": str(error), "exit_code": 3}, 3
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return code

if __name__ == "__main__":
    sys.exit(main())
