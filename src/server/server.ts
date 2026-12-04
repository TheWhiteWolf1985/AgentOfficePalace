import http from 'node:http';
import https from 'node:https';
import { ensureSelfSigned, type Config } from './config.js';
import { resolveCommand } from './workers.js';
import type { Ctx } from './office/context.js';
import { messaging } from './office/messaging.js';
import { createCore } from './office/core.js';
import { floorHelpers, openFloors } from './office/floors.js';
import { createLateServices, createServices } from './office/services.js';
import { people } from './office/people.js';
import { navigation } from './office/navigation.js';
import { gates } from './office/gates.js';
import { startTimers } from './office/timers.js';
import { findPublicDir } from './http/static.js';
import { requestHandler } from './http/router.js';
import { routes } from './http/routes/index.js';
import { dockerRoot, reconcileContainers } from './workers/docker.js';
import { startHookServer } from './hooks/server.js';
import { startPluginService } from './plugin-service.js';
import { acceptWebSockets } from './ws/upgrade.js';
import { stopServerRoom } from './http/routes/server-room.js';
import { officeImporter } from './office-package-import.js';
import { startRequestRuntime,prepareRequestGuards } from './requests/runtime.js';
import { RequestError } from './requests/contract.js';

/** What a test can set about how the office starts: the client bundle it serves, instead of the built one. */
export interface StartOptions {
  publicDir?: string;
  /** Isolated integration harnesses can leave unrelated shared connectors untouched. */
  backgroundPlugins?: boolean;
}

export async function startServer(cfg: Config, opts: StartOptions = {}) {
  if (cfg.httpsPort !== undefined && !cfg.httpsTls) await ensureSelfSigned(cfg);
  const publicDir = opts.publicDir ?? findPublicDir();
  // Everything the office's parts share (see office/context.ts), filled in a stage at a time in the
  // order the office has always started up in: the hook server already answers the workers still
  // running from the last office while the floors open.
  const ctx = {} as Ctx;
  Object.assign(ctx, messaging(ctx), floorHelpers(ctx), people(ctx), navigation(ctx), gates(ctx));
  Object.assign(ctx, createCore(ctx, cfg, publicDir));
  const releaseRequestGuards=prepareRequestGuards(cfg.dataDir,ctx.building.list());
  const { hookServer, hookPort } = await startHookServer(ctx);
  Object.assign(ctx, createServices(ctx));
  Object.assign(ctx, await openFloors(ctx, hookPort));
  Object.assign(ctx, createLateServices(ctx));
  const requestRuntime = await startRequestRuntime(cfg.dataDir, b => {
    const floor = ctx.floors.get(b.id);
    return !!floor && floor.def.forgejoId === b.repositoryId && floor.def.repo === b.repository;
  },(id,office)=>{const floor=ctx.workerFloor(id);const w=floor?.workers.get(id);return !!w&&floor?.id===office&&w.kind==='agent'&&w.runtime==='docker';},
  ()=>!!dockerRoot()&&[...ctx.floors.values()].every(f=>f.workers.list().every(w=>w.runtime==='docker')),
  {ready:b=>{const w=ctx.floors.get(b.id)?.workers.get(b.chief);return !!w&&!w.paused&&w.runtime==='docker'&&(w.status==='idle'||w.status==='done');},
    deliver:(b,prompt)=>{const workers=ctx.floors.get(b.id)?.workers;return !!workers&&workers.assignTask(b.chief,prompt,'Office requests',workers.ownerOf(b.chief));}})
    .catch(error => { console.warn('Office requests disabled:', error instanceof RequestError ? error.code : 'configuration or runtime unavailable'); return undefined; });
  ctx.requestServices=requestRuntime;
  if (dockerRoot()) void reconcileContainers(id => !!ctx.workerFloor(id)).catch(error => console.warn('Docker workers:', error.message));
  if (dockerRoot() && opts.backgroundPlugins !== false) void startPluginService().catch(error => console.warn('Plugin & Skills:', error.message));

  // --- HTTP ------------------------------------------------------------------------------------
  const handler = requestHandler(ctx, routes);
  const server = cfg.tls ? https.createServer({ cert: cfg.tls.cert, key: cfg.tls.key }, handler) : http.createServer(handler);

  const secureServer = cfg.httpsPort !== undefined && cfg.httpsTls ? https.createServer(cfg.httpsTls, handler) : undefined;

  // --- WebSocket -------------------------------------------------------------------------------
  acceptWebSockets(ctx, server);
  if (secureServer) acceptWebSockets(ctx, secureServer);
  const stopTimers = startTimers(ctx);

  const { services } = ctx;

  /** With `keep` (a restart), workers' terminals keep running for the next office to pick up. */
  let stopping:Promise<void>|undefined;
  const shutdown = (keep = false) => {
    if(stopping)return stopping;
    const stoppedRequests=Promise.resolve(requestRuntime?.stop()).then(()=>undefined,error=>{
      console.warn('Office requests stopped with ownership recovery required:',error instanceof RequestError?error.code:'STOP_UNAVAILABLE');return error;
    });
    const listeners=[server,secureServer,hookServer].filter(Boolean) as http.Server[];
    const closed=Promise.all(listeners.map(listener=>new Promise<void>(resolve=>listener.once('close',resolve))));
    stopping=Promise.all([stoppedRequests,closed]).then(([error])=>{releaseRequestGuards();if(error)throw error;});
    stopTimers();
    ctx.cancelFloorsChanged();
    services.stop();
    ctx.webhook.stop();
    ctx.machine.stop();
    stopServerRoom(ctx);
    ctx.sky.stop();
    for (const f of ctx.floors.values()) f.shutdown(keep);
    ctx.building.shutdown(keep);
    ctx.ledger.flush();
    ctx.conferenceWhiteboard.flush();
    ctx.limits.close();
    for (const a of ctx.accountLimits.values()) a.reader.close();
    ctx.signins.shutdown();
    for (const c of ctx.clients.values()) c.ws.close();
    server.close();
    secureServer?.close();
    hookServer.close();
    return stopping;
  };

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject); server.listen(cfg.port, cfg.host, resolve);
    });
    if (secureServer) await new Promise<void>((resolve, reject) => {
      secureServer.once('error', reject); secureServer.listen(cfg.httpsPort!, cfg.host, resolve);
    });
    if (secureServer) cfg.httpsPort = (secureServer.address() as import('node:net').AddressInfo).port;
    if (secureServer) ctx.auth.setSecureSibling((server.address() as import('node:net').AddressInfo).port, cfg.httpsPort!);
    services.start();
    void officeImporter(ctx).recover().catch(error => console.warn('Office import recovery:', error.message));
  } catch (error) { shutdown(); throw error; }

  /** A link (path and fragment) that signs one browser in, once; see Auth.linkKey. */
  const signInLink = () => `/login#key=${ctx.auth.linkKey()}`;

  return {
    server,
    secureServer,
    shutdown,
    accounts: ctx.accounts,
    publicDir,
    hookPort,
    signInLink,
    floors: () => [...ctx.floors.values()],
    projectsDir: () => ctx.building.projectsDir,
    resolvedAgent: resolveCommand(cfg.agentCmd),
  };
}
