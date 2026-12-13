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
  // Resolve the very same id the handler will consume. A malformed id must never
  // become a valid target by truncation, or by changing floors after attaching.
  if ('workerId' in msg && (typeof msg.workerId !== 'string' || msg.workerId.length > 32)) return;
  if (msg.t === 'worker.detach') {
    if (c.attached.has(msg.workerId)) handlers['worker.detach'](ctx,c,msg);
    return;
  }
  if([floor,...targets,...repositories].some(f=>f&&managedOffice(ctx.cfg.dataDir,f.id))&&/^(gh\.|queue\.|worker\.|changes\.|term\.|station\.)/.test(msg.t)) {
    if(msg.t==='worker.attach'&&floor&&targets[0]===floor) {
      const w=floor.workers.get(msg.workerId);
      if(w && (ctx.meOf(c.accountId).admin || (c.accountId && floor.workers.ownerOf(msg.workerId)===c.accountId))){
        const snap=floor.workers.attach(msg.workerId,c.id,c.peer.name,true);
        if(snap){c.attached.add(msg.workerId);ctx.sendTo(c,{t:'term.snapshot',workerId:msg.workerId,...snap,readOnly:true});}
        return;
      }
    }
    ctx.warn(c,'Questo ufficio usa il servizio incarichi controllato');return;
  }
  (handlers[msg.t] as AnyHandler)(ctx, c, msg);
}
