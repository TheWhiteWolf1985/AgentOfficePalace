// workers.json: every worker as the office last saw it, to pick them all back up after a restart.
import { agentAppearanceForId, sanitizeAgentAppearance } from '../../shared/agent-appearance.js';
import { existsSync, readFileSync } from 'node:fs';
import type { AgentProvider, WorkerInfo, WorkerStatus, WorkerTask } from '../../shared/protocol.js';
import { DESK_BY_ID } from '../../shared/layout.js';
import { isAgentProvider, savedEffort, savedModel } from '../../shared/providers.js';
import { providerAdapter } from '../providers/index.js';
import { reportedUsage } from '../reported-usage.js';
import { newTracker, restoreTracker, trackerUsage } from '../usage.js';
import { workedMs } from './clock.js';
import { midTurn } from './lifecycle.js';
import type { Worker, WorkerContext } from './types.js';
import { COLORS, newWorker } from './worker.js';
import { validRepos } from './worktree.js';
import type { AgentRegistry } from '../agent-registry.js';
import { atomicConfigurationFile } from '../configuration-files.js';
import { agentAssignment } from '../../shared/forgejo-agent.js';

/** What a worker with a live terminal can be doing. */
const RUNNING = new Set<unknown>(['starting', 'idle', 'working', 'done', 'needs_input'] satisfies WorkerStatus[]);

/** Requested runtime changes must be durable before starting or stopping an external container. */
export function setWorkerPaused(ctx:Pick<WorkerContext,'persist'>,w:Worker,value:boolean|undefined) {
 const before=w.info.paused;w.info.paused=value;
 try{ctx.persist();}catch(error){w.info.paused=before;throw error;}
}
export function unpauseWorker(ctx:Pick<WorkerContext,'persist'>,w:Worker):string|undefined {
 if(w.info.paused===false)return;
 try{setWorkerPaused(ctx,w,false);}catch(error){return (error as Error).message;}
}

/** Reserve the identity durably before any external agent process can be started. */
export function registerWorker(ctx:WorkerContext,info:WorkerInfo,owner?:string):Worker|string {
  const w=newWorker(info,newTracker());w.owner=owner;ctx.workers.set(info.id,w);
  if(info.prompt)ctx.notePrompt(w,info.prompt);
  try {ctx.persist();return w;}
  catch(error){ctx.workers.delete(info.id);return (error as Error).message;}
}

/** Saves every worker; `stopping`: the office is closing for good, so nobody is in the middle of anything. */
export function saveWorkers(file: string, workers: Iterable<Worker>, stopping: boolean,registry?:AgentRegistry) {
  const saved = [...workers].map(({ info, owner, tracker, state, hookToken, pty, bootBlocked, interrupted }) => ({
    id: info.id,
    assignment: info.assignment,
    owner,
    kind: info.kind,
    provider: info.provider,
    runtime: info.runtime,
    sharedCodexLogin: info.sharedCodexLogin,
    paused: info.paused,
    containerEngine: info.containerEngine,
    model: info.model,
    effort: info.effort,
    connectionAccountId: info.connectionAccountId,
    appearance: info.appearance,
    deskId: info.deskId,
    name: info.name,
    color: info.color,
    createdBy: info.createdBy,
    createdAt: info.createdAt,
    prompt: info.prompt,
    worktree: info.worktree,
    repos: info.repos,
    title: info.title,
    sessionId: info.sessionId,
    activity: info.activity,
    task: info.task,
    pr: info.pr,
    pastPrs: info.pastPrs,
    meeting: info.meeting,
    workedMs: workedMs(info),
    tracker: info.kind === 'agent' ? tracker : undefined,
    usage: providerAdapter(info.provider)?.usage?.persisted ? info.usage : undefined,
    ...providerAdapter(info.provider)?.usage?.save?.(state),
    // A terminal still running in the host, to pick back up after a restart. Its hooks keep the token.
    hookToken,
    pty: pty?.id ? { id: pty.id, status: info.status, acked: info.acked, waitingSince: info.waitingSince } : undefined,
    // In the middle of something: if its terminal doesn't make it through a restart, it carries on after.
    midTurn: !stopping && (!!interrupted || midTurn({ info, bootBlocked })),
  }));
  if(registry){registry.save(saved);return;}
  try {
    atomicConfigurationFile(file, Buffer.from(JSON.stringify(saved, null, 2)));
  } catch {
    // disk issues shouldn't take the office down
  }
}

/** Takes back the workers saved in `file` into `workers`, each at its desk (while it is free), all of them offline. */
export function restoreWorkers(file: string, workers: Map<string, Worker>, defaultProvider: AgentProvider, deskOccupied: (deskId: string) => boolean,registry?:AgentRegistry) {
  if (!registry && !existsSync(file)) return;
  try {
    const saved = (registry?registry.load():JSON.parse(readFileSync(file, 'utf8'))) as (Partial<WorkerInfo> & { owner?: unknown; tracker?: unknown; hookToken?: unknown; pty?: any; midTurn?: unknown } & Record<string, unknown>)[];
    for (const s of saved) {
      if (!s.id || !s.deskId || !DESK_BY_ID.has(s.deskId) || deskOccupied(s.deskId)) continue;
      const tracker = restoreTracker(s.tracker);
      const provider = s.kind === 'shell'
        ? undefined
        : isAgentProvider(s.provider)
          ? s.provider
          : tracker.transcript
            ? 'claude'
            : defaultProvider;
      const usage = providerAdapter(provider)?.usage;
      const info: WorkerInfo = {
        id: s.id,
        ...(s.assignment?{assignment:agentAssignment(s.assignment)}:{}),
        kind: s.kind === 'shell' ? 'shell' : 'agent',
        provider,
        ...(s.runtime === 'docker' && provider === 'codex' ? { runtime: 'docker' as const, sharedCodexLogin: s.sharedCodexLogin === true || undefined, paused: s.paused === true, containerEngine: s.containerEngine } : {}),
        model: savedModel(provider, s.model),
        effort: savedEffort(provider, s.effort),
        connectionAccountId: typeof s.connectionAccountId === 'string' ? s.connectionAccountId : undefined,
        deskId: s.deskId,
        name: s.name ?? 'Worker',
        color: s.color ?? COLORS[0],
        ...(s.kind !== 'shell' ? { appearance: sanitizeAgentAppearance(s.appearance) ?? agentAppearanceForId(s.id) } : {}),
        status: 'offline',
        acked: true,
        createdBy: s.createdBy ?? '?',
        createdAt: s.createdAt ?? Date.now(),
        prompt: s.prompt,
        worktree: s.worktree,
        repos: s.worktree ? validRepos(s.repos) : undefined,
        title: s.title,
        sessionId: s.sessionId,
        activity: s.activity,
        task: validTask(s.task),
        pr: s.pr && typeof s.pr.number === 'number' && typeof s.pr.url === 'string' ? { number: s.pr.number, url: s.pr.url } : undefined,
        pastPrs: Array.isArray(s.pastPrs) && s.pastPrs.every((n: unknown) => typeof n === 'number') && s.pastPrs.length ? s.pastPrs : undefined,
        usage: usage?.persisted ? reportedUsage(s.usage) : usage?.transcript && tracker.transcript ? trackerUsage(tracker) : undefined,
        cols: 100,
        rows: 30,
        viewers: [],
        viewerIds: [],
        meeting: typeof s.meeting === 'string' && DESK_BY_ID.get(s.deskId)?.room ? s.meeting : undefined,
        workedMs: typeof s.workedMs === 'number' && Number.isFinite(s.workedMs) && s.workedMs > 0 ? s.workedMs : undefined,
      };
      const w = newWorker(info, tracker, typeof s.hookToken === 'string' && s.hookToken ? s.hookToken : undefined);
      if (typeof s.owner === 'string' && s.owner) w.owner = s.owner;
      usage?.restore?.(w.state, s);
      w.screenDirty = false;
      if (typeof s.pty?.id === 'string') {
        const status: WorkerStatus = RUNNING.has(s.pty.status) ? s.pty.status : 'idle';
        w.saved = { ptyId: s.pty.id, status, acked: s.pty.acked !== false, waitingSince: typeof s.pty.waitingSince === 'number' ? s.pty.waitingSince : undefined };
      }
      // Mid-turn as the office went down: cut off, unless its terminal is picked back up still
      // running (adopt). An office from before midTurn only said so for a terminal in the host.
      w.interrupted = typeof s.midTurn === 'boolean' ? s.midTurn : s.pty?.status === 'working' || s.pty?.status === 'needs_input';
      if (info.prompt) w.prompts = [info.prompt.replace(/\s+/g, ' ').trim()];
      workers.set(info.id, w);
    }
  } catch(error) {
    if(registry)throw error;
    // corrupt state file: start fresh
  }
}

function validTask(t: unknown): WorkerTask | undefined {
  const v = t as Partial<WorkerTask> | undefined;
  return typeof v?.name === 'string' && typeof v.summary === 'string' ? { name: v.name, summary: v.summary } : undefined;
}
