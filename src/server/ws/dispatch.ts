import type { ClientMsg } from '../../shared/protocol.js';
import type { Ctx } from '../office/context.js';
import type { Client } from '../office/client.js';
import { handlers } from './handlers/index.js';
import { managedOffice } from '../requests/guards.js';

type AnyHandler = (ctx: Ctx, c: Client, msg: ClientMsg) => void;

/**
 * Hands a message to the handler for its type. Only a string that is one of the map's own keys is
 * a type, so a message that says it's a `constructor` or a `__proto__` goes nowhere, like one of a
 * type nobody handles, and so does one whose type only turns into a key (`['ping']`).
 */
export function dispatch(ctx: Ctx, c: Client, msg: ClientMsg): void {
  if (typeof msg.t !== 'string' || !Object.hasOwn(handlers, msg.t)) return;
  const floor=ctx.floorOf?.(c);
  const input=msg as unknown as Record<string,unknown>;
  const targets=[input.workerId,input.targetWorkerId].filter((id):id is string=>typeof id==='string').map(id=>ctx.workerFloor?.(id));
  const repositories=[input.repo,...(Array.isArray(input.repos)?input.repos:[])].filter((id):id is string=>typeof id==='string').map(id=>ctx.floors?.get(id));
  if([floor,...targets,...repositories].some(f=>f&&managedOffice(ctx.cfg.dataDir,f.id))&&/^(gh\.|queue\.|worker\.|changes\.)/.test(msg.t)) {
    ctx.warn(c,'Questo ufficio usa il servizio incarichi controllato');return;
  }
  (handlers[msg.t] as AnyHandler)(ctx, c, msg);
}
