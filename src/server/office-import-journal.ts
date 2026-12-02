import { existsSync, lstatSync, readFileSync, readdirSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import type { FloorDef } from './building.js';
import type { PortableOffice, OfficeImportState } from '../shared/office-package.js';
import { atomicConfigurationFile, privateDirectory } from './configuration-files.js';

export const importId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id);
export interface ImportJournal {
  schema: 1; id: string; requestHash: string; packageSha256: string; state: OfficeImportState; stage: string;
  createdAt: number; definition: PortableOffice; floor: FloorDef; workerIds: string[];
  projectsRoot: string; runtimeRoot: string; issuer: string; organization: string;
  wrapper: string; repoDescription: string; repoHead?: string; workspaceReady?: boolean;
  message?: string; remaining: string[];
}
export const unfinishedImport = (j: ImportJournal) => !['completed', 'rolled-back'].includes(j.state);
export function importDirectory(dataDir: string) { return path.join(dataDir, 'office-imports'); }
export function saveImport(dataDir: string, journal: ImportJournal) {
  if (!importId(journal.id)) throw Error('Identificativo importazione non valido');
  const dir = importDirectory(dataDir); privateDirectory(dir);
  atomicConfigurationFile(path.join(dir, journal.id + '.json'), Buffer.from(JSON.stringify(journal) + '\n'));
}
export function readImports(dataDir: string): ImportJournal[] {
  const dir = importDirectory(dataDir); if (!existsSync(dir)) return [];
  if (lstatSync(dir).isSymbolicLink() || !lstatSync(dir).isDirectory()) throw Error('Registro importazioni non valido');
  return readdirSync(dir).filter(n => n.endsWith('.json')).map(name => {
    const file = path.join(dir, name);
    if (!importId(name.slice(0, -5)) || lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile() || lstatSync(file).size > 4 * 1024 * 1024)
      throw Error('Registro importazioni non valido');
    const j = JSON.parse(readFileSync(file, 'utf8')) as ImportJournal;
    if (j.schema !== 1 || j.id !== name.slice(0, -5) || !Array.isArray(j.workerIds) || j.workerIds.some(id => !/^[a-f0-9]{12}$/.test(id))
      || !['queued','running','rolling-back','cleanup-required','rolled-back','completed'].includes(j.state)) throw Error('Registro importazioni non valido');
    return j;
  });
}
export const pendingImportFloors = (dataDir: string) => new Set(readImports(dataDir).filter(unfinishedImport).map(j => j.floor.id));

/** Only at startup, before this process can have an active writer. Atomic replacement keeps the last durable record. */
export function retireImportTemporaries(dataDir: string) {
  const dir=importDirectory(dataDir);if(!existsSync(dir))return;
  if(lstatSync(dir).isSymbolicLink()||!lstatSync(dir).isDirectory())throw Error('Registro importazioni non valido');
  for(const name of readdirSync(dir)) {
    const parts=name.split('.');
    if(parts.length!==4 || parts[1]!=='json' || parts[3]!=='tmp' || !importId(parts[0]) || !importId(parts[2]))continue;
    const file=path.join(dir,name);if(lstatSync(file).isSymbolicLink()||!lstatSync(file).isFile())throw Error('Temporaneo importazione non valido');
    unlinkSync(file);
  }
}
