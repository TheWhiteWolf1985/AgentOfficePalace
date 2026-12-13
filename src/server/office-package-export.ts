import { portableProfile } from './office-portable-profile.js';
import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AgentChoice, PromptsState } from '../shared/protocol.js';
import { agentAppearanceForId } from '../shared/agent-appearance.js';
import type { ForgeRole } from '../shared/forgejo-agent.js';
import type { PackageSource, PortableAgent, PortableOffice, PortableValue } from '../shared/office-package.js';
import { CONFIGURATION_DATABASE, CONFIGURATION_SCHEMA } from './floor-registry.js';
import { createOfficePackage, validatePortableOffice } from './office-package-format.js';
import { packageCheck } from './office-package-zip.js';

/** Distribution metadata when installed; the same version rule as release.yml for a source checkout. */
export function officePackageSource(): PackageSource {
  let directory = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++, directory = path.dirname(directory)) {
    const file = path.join(directory, 'package.json');
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    if (pkg.name !== 'agent-office') continue;
    if (existsSync(path.join(directory, '.git'))) {
      const git = (...args: string[]) => execFileSync('git', args, { cwd: directory, timeout: 5000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return { version: pkg.version.split('.').slice(0, 2).join('.') + '.' + git('rev-list', '--count', 'HEAD'), release: null, commit: git('rev-parse', 'HEAD') };
    }
    const manifest = path.join(directory, 'release.json');
    if (existsSync(manifest)) {
      const m = JSON.parse(readFileSync(manifest, 'utf8'));
      return { version: m.version, release: m.tag ?? null, commit: m.commit ?? null };
    }
    return { version: pkg.version, release: null, commit: null };
  }
  throw Error('Metadati della versione applicativa non disponibili');
}
function resolved(explicit: string | null, inherited?: string): PortableValue {
  if (explicit !== null) return { value: explicit, source: 'explicit' };
  if (inherited) return { value: inherited, source: 'office-default' };
  return { value: null, source: 'destination-default' };
}

/** Read portable fields from the caller's existing transaction; used by compensation too. */
export function readPortableOfficeSnapshot(db: Database.Database, officeId: string, defaults: AgentChoice): PortableOffice {
  const office = db.prepare('SELECT name,palette,wing FROM offices WHERE id=?').get(officeId) as { name: string; palette: number; wing: number } | undefined;
  packageCheck(office, 'OFFICE_NOT_FOUND', 'Ufficio non trovato');
  const labels: PortableOffice['office']['labels'] = {};
  for (const row of db.prepare('SELECT desk_id,label_text,label_color FROM office_desks WHERE office_id=? AND label_text IS NOT NULL ORDER BY desk_id').all(officeId) as { desk_id: string; label_text: string; label_color: string }[])
    labels[row.desk_id] = { text: row.label_text, color: row.label_color };
  type Row = { id: string; name: string; role: ForgeRole; desk_id: string; provider: string; model: string | null; effort: string | null; prompt: string | null; color: string | null; appearance_json: string | null; runtime: string; template_ref: string };
  const rows = db.prepare(`SELECT a.id,a.name,a.role,a.desk_id,s.provider,s.model,s.effort,s.prompt,s.color,s.appearance_json,c.runtime,c.template_ref
    FROM agents a LEFT JOIN agent_settings s ON s.agent_id=a.id LEFT JOIN agent_containers c ON c.agent_id=a.id
    WHERE a.office_id=? AND a.tenure='permanent' AND a.kind='agent' ORDER BY a.position,a.id`).all(officeId) as Row[];
  const agents: PortableAgent[] = rows.map((row, i) => {
    packageCheck(row.provider === 'codex' && row.runtime === 'docker' && row.template_ref === 'codex', 'RUNTIME_UNSUPPORTED', 'Il formato1 supporta agenti permanenti Codex con template Docker');
    const inherited = defaults.provider === row.provider ? defaults : undefined;
    return { key: 'agent-' + (i + 1), name: row.name, role: row.role, deskId: row.desk_id,
      color: row.color, appearance: row.appearance_json === null ? agentAppearanceForId(row.id) : JSON.parse(row.appearance_json),
      engine: { provider: 'codex', model: resolved(row.model, inherited?.model), effort: resolved(row.effort, inherited?.effort) }, initialInstructions: row.prompt };
  });
  return validatePortableOffice({ formatVersion: 1, office: { ...office, labels }, agents });
}

/** A read-only, short SQLite snapshot. No migration, manager, credential store or runtime is opened. */
export function readPortableOffice(dataDir: string, officeId: string, defaults: AgentChoice, custom?:PromptsState['custom']): PortableOffice {
  const file = path.join(dataDir, CONFIGURATION_DATABASE);
  packageCheck(existsSync(file) && !lstatSync(file).isSymbolicLink() && lstatSync(file).isFile(), 'STORAGE_UNAVAILABLE', 'Database di configurazione non disponibile');
  const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 5000 });
  try {
    db.pragma('query_only = ON');
    packageCheck(db.pragma('user_version', { simple: true }) === CONFIGURATION_SCHEMA, 'STORAGE_INCOMPATIBLE', 'Schema della configurazione non supportato');
    return db.transaction(() => {
      const office=readPortableOfficeSnapshot(db,officeId,defaults);
      return validatePortableOffice({...office,formatVersion:2,profile:portableProfile(db,dataDir,officeId,office.agents,defaults,custom)});
    }).deferred();
  } finally { db.close(); }
}
export function exportOfficePackage(dataDir: string, officeId: string, defaults: AgentChoice, source = officePackageSource(), custom?:PromptsState['custom']): Buffer {
  return createOfficePackage(readPortableOffice(dataDir, officeId, defaults, custom), source);
}
