import type { AgentAppearance } from './agent-appearance.js';
import type { ForgeRole } from './forgejo-agent.js';

export const OFFICE_PACKAGE_VERSION = 1;
export const OFFICE_PACKAGE_MAX_BYTES = 4 * 1024 * 1024;
export const OFFICE_PAYLOAD_MAX_BYTES = 2 * 1024 * 1024;
export const OFFICE_MANIFEST_MAX_BYTES = 16 * 1024;
export interface PortableValue { value: string | null; source: 'explicit' | 'office-default' | 'destination-default' }
export interface PortableAgent {
  key: string; name: string; role: ForgeRole; deskId: string;
  color: string | null; appearance: AgentAppearance | null;
  engine: { provider: 'codex'; model: PortableValue; effort: PortableValue };
  initialInstructions: string | null;
}
export interface PortableOffice {
  formatVersion: 1;
  office: { name: string; palette: number; wing: number; labels: Record<string, { text: string; color: string }> };
  agents: PortableAgent[];
}
export interface PackageSource { version: string; release: string | null; commit: string | null }
export interface OfficePackageReport {
  valid: true; validationOnly: true; formatVersion: 1; source: PackageSource; exportedAt: string;
  office: { name: string; permanentAgents: number; deskLabels: number };
  warnings: string[];
}

export interface OfficeImportOptions { officeName: string; agentNames: Record<string, string> }
export interface OfficeImportPreview {
  packageSha256: string; confirmation: string; officeName: string; warnings: string[];
  repository: string; workspace: string;
  agents: { key: string; originalName: string; name: string; role: ForgeRole; deskId: string; model: string | null; effort: string | null; modelSource: string; effortSource: string }[];
}
export type OfficeImportState = 'queued' | 'running' | 'rolling-back' | 'cleanup-required' | 'rolled-back' | 'completed';
export interface OfficeImportOperation {
  id: string; state: OfficeImportState; stage: string; officeName: string; agents: number; createdAt: number;
  floorId?: string; repository?: string; workspace?: string; message?: string; remaining: string[];
}
