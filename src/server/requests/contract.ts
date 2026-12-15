import type { IssuePhaseLabels } from './phase-labels.js';

export const CONTRACT = '1';
export const OPERATIONS = ['identity', 'offices', 'policy', 'status', 'delivery', 'submit', 'link', 'clarify'] as const;
export type Operation = typeof OPERATIONS[number];
export const LIMITS = Object.freeze({ bodyBytes: 65_536, responseBytes: 262_144, mcpResponseBytes: 1_048_576,
  policyBytes: 65_536, pageSize: 50, perMinute: 60,
  concurrency: 4, timeoutMs: 10_000, tokenTtlMs: 86_400_000, idempotencyMs: 30 * 86_400_000, maxCriteria:20,criterionCharacters:500,maxText: 16_000,executors:10 });
export class RequestError extends Error {
  constructor(readonly code: string, readonly status = 400, readonly hint?:string) { super(hint?code+': '+hint:code); }
}
export class CriteriaError extends RequestError {
  constructor(readonly issues:{field:'criteria';index:number;length:number;limit:number}[]){
    super('CRITERIA_TOO_LONG',400);
  }
}
export function successCriteria(input:unknown) {
  check(Array.isArray(input)&&input.length>0&&input.length<=LIMITS.maxCriteria,'CRITERIA_REQUIRED');
  const issues:CriteriaError['issues']=[];
  input.forEach((value,index)=>{
    if(typeof value!=='string')return;
    const length=Array.from(value).length;
    if(length>LIMITS.criterionCharacters)issues.push({field:'criteria',index,length,limit:LIMITS.criterionCharacters});
  });
  if(issues.length)throw new CriteriaError(issues);
  return input.map(value=>{
    const checked=text(value,2*LIMITS.criterionCharacters);
    check(Buffer.from(checked).toString('utf8')===checked,'INVALID_TEXT');
    return checked;
  });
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
  required: readonly ['analysis', 'editing']; publication: 'tracker-default-branch' | 'verified-git-target';
  documentation?: DocumentationPolicy;
  issueLabels?: IssuePhaseLabels;
}
export interface DocumentationPolicy {
  version: 1; target: string; allowed: string[]; protected: string[]; sources: string[];
  reviewers: { writing: number; analysis: number; editing: number };
  maxFiles: number; maxFileBytes: number; maxTotalBytes: number;
  validation?:{id:string;digest:string};
  sourceRegistry?:{format:'wiki-source-pages-v1';path:string;sourceIds?:string[]};
}
export interface ChangedFile {
  path: string; operation: 'create'|'update'; before: string|null; after: string; bytes: number;
}
export interface ChangeSet {
  version: 1; base: string; sha: string; digest: string; files: ChangedFile[]; author: string;
}
export interface PublicationReceipt {
  version: 1; target: string; request: string; revision: number; attempt: number; base: string;
  merge: string; changeSet: string; files: {path:string;sha256:string}[]; verifiedAt: number; digest: string;
}
export interface OfficeBinding {
  id: string; name: string; chief: string; provider: 'forgejo'; server: string; repositoryId: number;
  repository: string; owner: { instance: string; generation: number }; policy: Policy;
}
export type Action = 'discover' | 'read' | 'submit' | 'clarify' | 'execute';
export interface Grant {
  id: string; hash: string; subject: string; instance: string; expires: number|null; lifetime?: 'permanent'; revoked: boolean;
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
export interface SourceSpec {file:string;required:boolean}
export function sourceSpecs(value:unknown):SourceSpec[]{
  check(Array.isArray(value)&&value.length<=20,'INVALID_SOURCES');
  const files=new Set<string>();
  return value.map(item=>{
    const v=object(item);fields(v,['file','required']);
    const file=text(v.file,512);
    check(typeof v.required==='boolean'&&!files.has(file),'INVALID_SOURCES');files.add(file);
    return {file,required:v.required};
  });
}
export interface RequestRow {
  sources?:SourceSpec[];
  sourceChecks?:{base:string;status:('available'|'missing'|'restricted'|'unreadable')[]};
  rework?:{previous:string;current:string;actor:string;role:string;reason:string;repeat:string[];next:string[];revision:number;files:string[]};

  id: string; office: string; requester: string; assigned: string[]; revision: number; sequence: number; title: string; criteria: string[];
  clarifications: { by: string; text: string; at: number }[];
  policyHash: string; receivedAt: number; execution: 'received' | 'registering' | 'awaiting-chief' | 'working' | 'review' | 'publishing' | 'stopped' | 'uncertain';
  issue?: TrackerFacts; acceptedBy?: string; attempt: number; artifact?: { sha: string; path: string; digest: string };
  approvals: { stage: 'writing' | 'analysis' | 'editing'; actor: string; revision: number; policyHash: string; sha: string; evidence: string }[];
  pr?: { id: number; sha: string; state: 'open' | 'closed' | 'merged';openedBy?:string;creator?:string;merge?:string };
  delivery?: { sha: string; path: string; digest: string; evidence: Record<string, string>; observedAt: number; limitations?:{index:number;status:string}[] };
  anomaly?: string;
  delegates?: {id:string;role:'writer'|'analyst'|'editor';revision:number;policyHash:string}[];
  authorization?:string;
  blocked?:{code:string;at:number;action?:string};
  linkedIssue?:number;
  changes?:ChangeSet;
  documentBase?:string;
  chiefApproval?:{actor:string;sha:string;revision:number;policyHash:string;review:number};
  publication?:{target:string;merge:string;state:'pending'|'blocked'|'verified';receipt?:PublicationReceipt;error?:string};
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
  recordNote?(binding:OfficeBinding,number:number,marker:string,note:string,mayCreate:boolean,kind?:'clarification'|'link'|'delivery'|'rejection'):Promise<void>;
}
