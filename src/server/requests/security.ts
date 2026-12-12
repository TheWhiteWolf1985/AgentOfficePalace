import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { CONTRACT, LIMITS, check, object, type Grant, type Action, type Principal, type RequestRow } from './contract.js';

export const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex');
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.entries(value).sort(([a],[b]) => a.localeCompare(b))
    .map(([k,v]) => JSON.stringify(k) + ':' + canonical(v)).join(',') + '}';
  return JSON.stringify(value);
}
export function machineGrant(instance: string, subject: string, offices: string[], actions: Action[], now = Date.now(), persistent = false) {
  check(instance.length > 0 && subject.length > 0 && offices.length > 0 && typeof persistent === 'boolean', 'INVALID_GRANT');
  const token = randomBytes(32).toString('base64url'), id = randomBytes(12).toString('hex');
  const grant: Grant = { id, hash: fingerprint(token), subject, instance, offices: [...offices], actions: [...actions],
    expires: persistent ? null : now + LIMITS.tokenTtlMs, revoked: false, assignedRequests: [] };
  return { token, grant };
}
/** A permanent grant is explicit and machine-only. Malformed or omitted expiries fail closed. */
function liveGrant(grant: Grant, now: number) {
  return !grant.revoked && (grant.expires === null ? grant.browserAccount === undefined :
    typeof grant.expires === 'number' && Number.isFinite(grant.expires) && grant.expires > now);
}
/** Load on every operation: no positive authorization cache or browser/admin identity fallback. */
export class RequestAuthority {
  constructor(readonly instance: string, private grants: () => readonly Grant[], private now = Date.now) {}
  authenticate(token: string, instance: string, contract: string): Principal {
    check(contract === CONTRACT, 'CONTRACT_INCOMPATIBLE', 409);
    check(instance === this.instance, 'INSTANCE_MISMATCH', 403);
    check(typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token), 'UNAUTHORIZED', 401);
    let rows: readonly Grant[];
    try { rows = this.grants(); } catch { throw new Error('AUTHORITY_UNAVAILABLE'); }
    const hash = Buffer.from(fingerprint(token), 'hex');
    const matches = rows.filter(g => !g.browserAccount&&/^[a-f0-9]{64}$/.test(g.hash) && timingSafeEqual(hash, Buffer.from(g.hash, 'hex')));
    check(matches.length === 1, 'UNAUTHORIZED', 401);
    const grant = matches[0];
    check(grant.instance === instance && liveGrant(grant,this.now()), 'UNAUTHORIZED', 401);
    check(typeof grant.subject === 'string' && Array.isArray(grant.offices) && Array.isArray(grant.actions) && Array.isArray(grant.assignedRequests), 'UNAUTHORIZED', 401);
    return { id: grant.id, subject: grant.subject, instance, grant };
  }
  browser(account:string):Principal {
    const matches=this.grants().filter(g=>g.browserAccount===account&&g.instance===this.instance&&liveGrant(g,this.now()));
    check(matches.length===1,'UNAUTHORIZED',401);const grant=matches[0];return {id:grant.id,subject:grant.subject,instance:this.instance,grant};
  }
  receipt(row:RequestRow) {
    const matches=this.grants().filter(g=>g.id===row.authorization&&g.subject===row.requester&&g.instance===this.instance&&
      liveGrant(g,this.now())&&g.offices.includes(row.office)&&g.actions.includes('submit'));
    check(matches.length===1,'UNAUTHORIZED',401);
  }
  clarification(row:RequestRow,id:string) {
    const matches=this.grants().filter(g=>g.id===id&&g.instance===this.instance&&liveGrant(g,this.now()));
    check(matches.length===1,'UNAUTHORIZED',401);const grant=matches[0];
    this.allow({id:grant.id,subject:grant.subject,instance:this.instance,grant},row.office,'clarify',row);
  }
  allow(p: Principal, office: string, action: Action, request?: RequestRow) {
    check(p.grant.offices.includes(office) && p.grant.actions.includes(action), 'NOT_FOUND', 404);
    if (request) check(request.office === office && (request.requester === p.subject ||
      request.assigned.includes(p.subject) || p.grant.assignedRequests.includes(request.id)), 'NOT_FOUND', 404);
  }
}
export function grantFile(file: string): Grant[] {
  const st = lstatSync(file);
  check(st.isFile() && !st.isSymbolicLink() && st.size <= 262_144, 'AUTHORITY_UNAVAILABLE', 503);
  if (process.platform !== 'win32') check((st.mode & 0o077) === 0, 'AUTHORITY_UNAVAILABLE', 503);
  const value = JSON.parse(readFileSync(file, 'utf8'));
  check(Array.isArray(value) && value.length <= 256, 'AUTHORITY_UNAVAILABLE', 503);
  for (const row of value) object(row);
  return value;
}
export class RequestLimits {
  private clients = new Map<string, { started: number; used: number }>();
  private active = 0;
  constructor(private now = Date.now) {}
  enter(p: Principal) {
    const now = this.now();
    for (const [id, row] of this.clients) if (now - row.started >= 60_000) this.clients.delete(id);
    const row = this.clients.get(p.id) ?? { started: now, used: 0 };
    check(++row.used <= LIMITS.perMinute, 'RATE_LIMITED', 429); this.clients.set(p.id, row);
    check(this.active < LIMITS.concurrency, 'BUSY', 429); this.active++;
    let released = false;
    return () => { if (!released) { released = true; this.active--; } };
  }
}
