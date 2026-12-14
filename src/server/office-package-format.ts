import { validateProfile } from './office-portable-profile.js';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { TextDecoder } from 'node:util';
import { sanitizeAgentAppearance } from '../shared/agent-appearance.js';
import { canLabel, cleanLabel, SIGN_COLORS } from '../shared/floorplan.js';
import { CHIEF_DESK, DESK_BY_ID, deskBuilt, WING } from '../shared/layout.js';
import { savedEffort, savedModel } from '../shared/providers.js';
import { cleanWorkerName, workerNameKey } from '../shared/worker-identity.js';
import { OFFICE_PAYLOAD_MAX_BYTES, type OfficePackageReport, type PackageSource, type PortableOffice, type PortableValue } from '../shared/office-package.js';
import { packageCheck, OfficePackageError, readOfficeZip, writeOfficeZip } from './office-package-zip.js';

export const packageSha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function configCheck(ok: unknown): asserts ok { packageCheck(ok, 'CONFIG_INVALID', 'Configurazione ufficio non valida o incompatibile'); }
function object(value: unknown, keys: string[]): Record<string, any> {
  configCheck(value && typeof value === 'object' && !Array.isArray(value));
  const o = value as Record<string, unknown>;
  configCheck(Object.keys(o).sort().join(',') === [...keys].sort().join(','));
  return o;
}
const text = (value: unknown, max: number) => typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f]/.test(value);
function portableValue(value: unknown, field: 'model' | 'effort'): PortableValue {
  const r = object(value, ['value', 'source']);
  configCheck(['explicit', 'office-default', 'destination-default'].includes(r.source));
  configCheck(r.source === 'destination-default' ? r.value === null : typeof r.value === 'string' && r.value.length > 0);
  configCheck(r.value === null || (field === 'model' ? savedModel('codex', r.value) : savedEffort('codex', r.value)) === r.value);
  return r as PortableValue;
}
/** Allowlisted portable fields only; local identities, paths and secrets have no slots in this schema. */
export function validatePortableOffice(value: unknown): PortableOffice {
  const v2=(value as PortableOffice|null)?.formatVersion===2;
  const root = object(value, ['formatVersion', 'office', 'agents',...(v2?['profile']:[])]); configCheck(v2||root.formatVersion === 1);
  const office = object(root.office, ['name', 'palette', 'wing', 'labels']);
  configCheck(text(office.name, 80) && office.name.trim() === office.name);
  configCheck(Number.isSafeInteger(office.palette) && office.palette >= 0 && office.palette <= 65535);
  configCheck(Number.isInteger(office.wing) && office.wing >= 0 && office.wing <= WING.rows);
  configCheck(office.labels && typeof office.labels === 'object' && !Array.isArray(office.labels));
  configCheck(Object.keys(office.labels).length <= DESK_BY_ID.size);
  for (const [desk, v] of Object.entries(office.labels)) {
    const label = object(v, ['text', 'color']);
    configCheck(canLabel(desk) && typeof label.text === 'string' && label.text.length > 0
      && cleanLabel(label.text) === label.text && SIGN_COLORS.some(c => c.color === label.color));
  }
  configCheck(Array.isArray(root.agents) && root.agents.length <= DESK_BY_ID.size);
  const names = new Set<string>(), desks = new Set<string>(), keys = new Set<string>(); let chiefs = 0;
  for (const a of root.agents) {
    const agent = object(a, ['key', 'name', 'role', 'deskId', 'color', 'appearance', 'engine', 'initialInstructions']);
    configCheck(typeof agent.key === 'string' && /^agent-[1-9]\d{0,2}$/.test(agent.key) && !keys.has(agent.key)); keys.add(agent.key);
    configCheck(text(agent.name, 100) && cleanWorkerName(agent.name) === agent.name && !names.has(workerNameKey(agent.name))); names.add(workerNameKey(agent.name));
    configCheck(['chief', 'supervisor', 'operator'].includes(agent.role)); if (agent.role === 'chief') chiefs++;
    const desk = DESK_BY_ID.get(agent.deskId);
    configCheck(desk && !desk.station && !desk.room && deskBuilt(desk, office.wing) && !desks.has(desk.id)); desks.add(desk.id);
    configCheck((agent.role === 'chief') === (agent.deskId === CHIEF_DESK.id));
    configCheck(agent.color === null || typeof agent.color === 'string' && /^#[0-9a-f]{6}$/i.test(agent.color));
    configCheck(agent.appearance === null || isDeepStrictEqual(sanitizeAgentAppearance(agent.appearance), agent.appearance));
    const engine = object(agent.engine, ['provider', 'model', 'effort']); configCheck(engine.provider === 'codex');
    portableValue(engine.model, 'model'); portableValue(engine.effort, 'effort');
    configCheck(agent.initialInstructions === null || typeof agent.initialInstructions === 'string' && agent.initialInstructions.length <= 20000 && !agent.initialInstructions.includes('\0'));
  }
  configCheck(chiefs <= 1);
  if(v2)validateProfile(root.profile,root.agents);
  return value as PortableOffice;
}

export interface OfficeManifest { formatVersion?:1|2; source: PackageSource; exportedAt: string; bytes: number; sha256: string }
const version = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function validManifest(m: OfficeManifest) {
  packageCheck(version.test(m.source.version) && (m.source.release === null || m.source.release === 'v' + m.source.version || new RegExp('^v' + m.source.version.replaceAll('.', '\\.') + '-rc\\.[1-9]\\d*$').test(m.source.release))
    && (m.source.commit === null || /^[a-f0-9]{40}$/.test(m.source.commit)), 'MANIFEST_INVALID', 'Versione software nel manifest non valida');
  packageCheck(typeof m.exportedAt === 'string' && Number.isFinite(Date.parse(m.exportedAt)) && new Date(m.exportedAt).toISOString() === m.exportedAt
    && Number.isSafeInteger(m.bytes) && m.bytes > 0 && m.bytes <= OFFICE_PAYLOAD_MAX_BYTES && /^[a-f0-9]{64}$/.test(m.sha256), 'MANIFEST_INVALID', 'Metadati del manifest non validi');
}
export function writeOfficeManifest(m: OfficeManifest): Buffer {
  validManifest(m);
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>\n<office-package format-version="${m.formatVersion??1}" application="agent-office-palace">\n  <source version="${m.source.version}" release="${m.source.release ?? ''}" commit="${m.source.commit ?? ''}"/>\n  <exported-at>${m.exportedAt}</exported-at>\n  <requirements reader-format="${m.formatVersion??1}" layout="office-v1" runtime="codex"/>\n  <files>\n    <file path="office.json" bytes="${m.bytes}" sha256="${m.sha256}"/>\n  </files>\n</office-package>\n`, 'utf8');
}
const utf8 = new TextDecoder('utf-8', { fatal: true });
function decode(bytes: Buffer): string {
  try { return utf8.decode(bytes); } catch { throw new OfficePackageError('ENCODING_INVALID', 'Il pacchetto deve contenere testo UTF-8 valido'); }
}
/** Fixed manifest grammar: no DTD, entities, namespaces, processing instructions or extra elements. */
export function readOfficeManifest(bytes: Buffer): OfficeManifest {
  const xml = decode(bytes);
  const bad = () => { throw new OfficePackageError('MANIFEST_INVALID', 'manifest.xml non valido o formato non supportato'); };
  if (xml.includes('<!') || xml.includes('&')) bad();
  const match = xml.match(/^\s*(?:<\?xml version="1\.0" encoding="UTF-8"\?>\s*)?<office-package\s+([^<>]+)>\s*<source\s+([^<>]+)\/>\s*<exported-at>([^<>]+)<\/exported-at>\s*<requirements\s+([^<>]+)\/>\s*<files>\s*<file\s+([^<>]+)\/>\s*<\/files>\s*<\/office-package>\s*$/u);
  if (!match) return bad();
  function attributes(raw: string, names: string[]) {
    const result: Record<string, string> = Object.create(null); let rest = raw.trim();
    while (rest) {
      const m = rest.match(/^([a-z][a-z0-9-]*)="([^"<>\x00-\x1f]*)"(?:\s+|$)/u);
      if (!m || !names.includes(m[1]) || Object.hasOwn(result, m[1])) return bad();
      result[m[1]] = m[2]; rest = rest.slice(m[0].length);
    }
    if (Object.keys(result).length !== names.length) return bad();
    return result;
  }
  const root = attributes(match[1], ['format-version', 'application']);
  const source = attributes(match[2], ['version', 'release', 'commit']);
  const requirements = attributes(match[4], ['reader-format', 'layout', 'runtime']);
  const file = attributes(match[5], ['path', 'bytes', 'sha256']);
  packageCheck(['1','2'].includes(root['format-version']) && root.application === 'agent-office-palace' && requirements['reader-format'] === root['format-version']
    && requirements.layout === 'office-v1' && requirements.runtime === 'codex', 'INCOMPATIBLE', 'Formato o requisiti del pacchetto non supportati');
  packageCheck(file.path === 'office.json' && /^[1-9]\d{0,7}$/.test(file.bytes), 'MANIFEST_FILES', 'Inventario dei file nel manifest non valido');
  const manifest: OfficeManifest = { ...(root['format-version']==='2'&&{formatVersion:2 as const}),source: { version: source.version, release: source.release || null, commit: source.commit || null }, exportedAt: match[3], bytes: Number(file.bytes), sha256: file.sha256 };
  validManifest(manifest); return manifest;
}
export function createOfficePackage(office: PortableOffice, source: PackageSource, exportedAt = new Date().toISOString()): Buffer {
  validatePortableOffice(office);
  const payload = Buffer.from(JSON.stringify(office, null, 2) + '\n', 'utf8');
  const manifest = writeOfficeManifest({ formatVersion:office.formatVersion,source, exportedAt, bytes: payload.length, sha256: packageSha256(payload) });
  return writeOfficeZip(new Map([['manifest.xml', manifest], ['office.json', payload]]));
}
export function validateOfficePackage(zip: Buffer): { office: PortableOffice; report: OfficePackageReport } {
  const files = readOfficeZip(zip), manifest = readOfficeManifest(files.get('manifest.xml')!), payload = files.get('office.json')!;
  packageCheck(payload.length === manifest.bytes, 'SIZE_MISMATCH', 'Dimensione di office.json diversa da quella dichiarata');
  packageCheck(packageSha256(payload) === manifest.sha256, 'HASH_MISMATCH', 'Fingerprint SHA-256 di office.json non corrispondente');
  let value: unknown;
  try { value = JSON.parse(decode(payload)); } catch (error) {
    if (error instanceof OfficePackageError) throw error;
    throw new OfficePackageError('CONFIG_INVALID', 'office.json non contiene JSON valido');
  }
  const office = validatePortableOffice(value), warnings: string[] = [];
  packageCheck(office.formatVersion===(manifest.formatVersion??1),'INCOMPATIBLE','Versione interna non coerente con il manifest');
  if(office.profile?.validators)warnings.push('Validatori LLM Wiki v1 importati come proposta. Confermare in Gestione piani prima di usarli.');
  if(!office.profile)warnings.push('Pacchetto storico senza policy. Verificare le istruzioni prima di avviare gli agenti.');
  for(const a of office.agents)if(/\bVM\s*\d+\b|\boffice_repository\b|https?:\/\/|\b(?:\d{1,3}\.){3}\d{1,3}\b/i.test(a.initialInstructions??''))
    warnings.push(a.name+' — riferimenti locali nelle istruzioni. Adattarli prima di avviare.');
  for (const agent of office.agents) for (const field of ['model', 'effort'] as const)
    if (agent.engine[field].source === 'destination-default') warnings.push(`${agent.name}: ${field} ereditato dalla destinazione`);
  return { office, report: { valid: true, validationOnly: true, formatVersion: office.formatVersion, source: manifest.source, exportedAt: manifest.exportedAt,
    office: { name: office.office.name, permanentAgents: office.agents.length, deskLabels: Object.keys(office.office.labels).length }, warnings } };
}
