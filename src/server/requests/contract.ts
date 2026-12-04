export const CONTRACT = '1';
export const OPERATIONS = ['identity', 'offices', 'policy', 'status', 'delivery', 'submit', 'link', 'clarify'] as const;
export type Operation = typeof OPERATIONS[number];
export const LIMITS = Object.freeze({ bodyBytes: 65_536, responseBytes: 262_144, mcpResponseBytes: 1_048_576,
  policyBytes: 65_536, pageSize: 50, perMinute: 60,
  concurrency: 4, timeoutMs: 10_000, tokenTtlMs: 86_400_000, idempotencyMs: 30 * 86_400_000, maxText: 16_000,executors:10 });
export class RequestError extends Error {
  constructor(readonly code: string, readonly status = 400) { super(code); }
}
export function check(value: unknown, code: string, status = 400): asserts value {
  if (!value) throw new RequestError(code, status);
}
export function text(value: unknown, max: number = LIMITS.maxText): string {
  check(typeof value === 'string' && value.trim() && value.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value), 'INVALID_TEXT');
  return value.trim();
}
export function object(value: unknown): Record<string, unknown> {
  check(!!value && typeof value === 'object' && !Array.isArray(value), 'INVALID_OBJECT');
  return value as Record<string, unknown>;
}
export function fields(value: Record<string, unknown>, allowed: readonly string[]) {
  check(Object.keys(value).every(key => allowed.includes(key)), 'UNKNOWN_FIELD');
}
export interface Policy {
  id: string; revision: number; guidance: string; approved: boolean;
  required: readonly ['analysis', 'editing']; publication: 'tracker-default-branch';
}
export interface OfficeBinding {
  id: string; name: string; chief: string; provider: 'forgejo'; server: string; repositoryId: number;
  repository: string; owner: { instance: string; generation: number }; policy: Policy;
}
export type Action = 'discover' | 'read' | 'submit' | 'clarify' | 'execute';
export interface Grant {
  id: string; hash: string; subject: string; instance: string; expires: number; revoked: boolean;
  offices: string[]; actions: Action[]; assignedRequests: string[];
  linkableIssues?: Record<string, number[]>;
  browserAccount?: string;
}
export interface Principal { id: string; subject: string; instance: string; grant: Grant }
export interface Gates {
  providerFence: boolean; providerGuards: boolean; allIngresses: boolean; recovery: boolean;
  policyMapping: boolean; distribution: boolean;
}
export const CLOSED_GATES: Gates = Object.freeze({ providerFence: false, providerGuards: false, allIngresses: false,
  recovery: false, policyMapping: false, distribution: false });
export interface TrackerFacts {
  issueId: number; number: number; state: 'open' | 'closed'; observedAt: number;
  repositoryId: number; server: string; marker: string;
  contentHash?:string;
}
export interface RequestRow {
  id: string; office: string; requester: string; assigned: string[]; revision: number; sequence: number; title: string; criteria: string[];
  clarifications: { by: string; text: string; at: number }[];
  policyHash: string; receivedAt: number; execution: 'received' | 'registering' | 'awaiting-chief' | 'working' | 'review' | 'publishing' | 'stopped' | 'uncertain';
  issue?: TrackerFacts; acceptedBy?: string; attempt: number; artifact?: { sha: string; path: string; digest: string };
  approvals: { stage: 'analysis' | 'editing'; actor: string; revision: number; policyHash: string; sha: string; evidence: string }[];
  pr?: { id: number; sha: string; state: 'open' | 'closed' | 'merged' };
  delivery?: { sha: string; path: string; digest: string; evidence: Record<string, string>; observedAt: number };
  anomaly?: string;
  delegates?: {id:string;role:'writer'|'analyst'|'editor';revision:number;policyHash:string}[];
  authorization?:string;
  blocked?:{code:string;at:number};
  linkedIssue?:number;
}
export interface Provider {
  assertOwner(binding: OfficeBinding, instance: string): Promise<void>;
  findIssue(binding: OfficeBinding, marker: string): Promise<TrackerFacts[]>;
  createIssue(binding: OfficeBinding, marker: string, title: string,details?:{criteria:string[];policyHash:string}): Promise<TrackerFacts>;
  issue(binding: OfficeBinding, number: number): Promise<TrackerFacts>;
  openPr(binding: OfficeBinding, sha: string, marker: string): Promise<{ id: number; sha: string; state: 'open' }>;
  closePr(binding: OfficeBinding, number: number, sha: string): Promise<void>;
  verifyPublication(binding: OfficeBinding, artifact: NonNullable<RequestRow['artifact']>, pr: NonNullable<RequestRow['pr']>): Promise<boolean>;
  stageArtifact?(binding:OfficeBinding,request:string,attempt:number,file:string,content:string,previous?:RequestRow['artifact']):Promise<NonNullable<RequestRow['artifact']>>;
  readArtifact?(binding:OfficeBinding,artifact:NonNullable<RequestRow['artifact']>):Promise<string>;
  mergePr?(binding:OfficeBinding,pr:NonNullable<RequestRow['pr']>):Promise<void>;
  closeIssue?(binding:OfficeBinding,issue:TrackerFacts):Promise<TrackerFacts>;
  recordNote?(binding:OfficeBinding,number:number,marker:string,note:string,mayCreate:boolean,kind?:'clarification'|'link'):Promise<void>;
}
