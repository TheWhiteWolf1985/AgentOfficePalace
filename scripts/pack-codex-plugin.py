"""Build a bounded, credential-free Codex plugin ZIP using only tracked templates."""
import argparse
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import urlsplit
import uuid
import zipfile

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'integrations/codex/plugin'
FILES = ('.codex-plugin/plugin.json', '.mcp.json', 'Install.ps1', 'README.md',
         'scripts/Get-OfficeHeaders.ps1', 'skills/office-request/SKILL.md')


def build(output, url=None, instance=None, ca=None):
    if bool(url) != bool(instance):
        raise ValueError('URL and instance must be provided together')
    entries = {'LICENSE': (ROOT / 'LICENSE').read_bytes()}
    for name in FILES:
        path = SOURCE / name
        if path.is_symlink() or not path.is_file():
            raise ValueError('Missing regular plugin component: ' + name)
        entries[name] = path.read_bytes()
    if url:
        target = urlsplit(url)
        if any(ord(c) < 33 for c in url) or target.port == 0 or target.scheme != 'https' or not target.hostname or target.username or target.password or target.query or target.fragment or target.path != '/mcp':
            raise ValueError('Only an exact HTTPS /mcp endpoint without credentials is supported')
        identity = str(uuid.UUID(instance))
        if identity != instance or uuid.UUID(identity).int == 0:
            raise ValueError('Invalid instance')
        config = json.loads(entries['.mcp.json'])
        config['mcpServers']['office']['url'] = url
        config['mcpServers']['office']['http_headers']['X-AOP-Instance'] = identity
        entries['.mcp.json'] = (json.dumps(config, indent=2) + '\n').encode()
        entries['connection.json'] = (json.dumps({'schema': 1, 'url': url, 'instance': identity, 'contract': '1'}, indent=2) + '\n').encode()
    if ca:
        certificate = Path(ca)
        raw = certificate.read_bytes()
        if certificate.is_symlink() or len(raw) > 32768 or b'PRIVATE KEY' in raw or not re.fullmatch(rb'\s*-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\s*', raw):
            raise ValueError('A public PEM certificate is required')
        entries['office-ca.pem'] = raw
    checksums = {name: hashlib.sha256(raw).hexdigest() for name, raw in sorted(entries.items())}
    entries['checksums.json'] = (json.dumps({'schema': 1, 'files': checksums}, indent=2) + '\n').encode()
    output = Path(output)
    if output.exists():
        raise ValueError('Output already exists; choose a fresh path')
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open('xb') as stream, zipfile.ZipFile(stream, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
        for name, raw in sorted(entries.items()):
            entry = zipfile.ZipInfo('agent-office-palace/' + name, (2026, 1, 1, 0, 0, 0))
            entry.external_attr = 0o100644 << 16
            entry.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(entry, raw)
    return {'path': str(output.resolve()), 'bytes': output.stat().st_size,
            'sha256': hashlib.sha256(output.read_bytes()).hexdigest(), 'files': len(entries)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--url')
    parser.add_argument('--instance')
    parser.add_argument('--ca', type=Path)
    args = parser.parse_args()
    print(json.dumps(build(args.output, args.url, args.instance, args.ca)))
