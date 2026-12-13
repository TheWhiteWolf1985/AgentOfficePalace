import { managedOffice } from '../requests/guards.js';
import type { Ctx } from './context.js';
import { SLOW_CLIENT_BYTES } from './client.js';

/** The office's own clocks: terminals re-sent to viewers who fell behind, and the heartbeat. Returns what stops them. */
export function startTimers(ctx: Ctx): () => void {
  const { clients } = ctx;
  const boards = setInterval(()=>{
    if(!ctx.requestServices)return;
    for(const c of clients.values()){
      const floor=ctx.floorOf(c);
      if(!floor||c.out||!managedOffice(ctx.cfg.dataDir,floor.id)||c.ws.bufferedAmount>SLOW_CLIENT_BYTES/8)continue;
      let controlled:ReturnType<typeof ctx.requestServices.service.board>=[];
      try{
        if(ctx.stillIn(c))controlled=ctx.requestServices.service.board(floor.id,c.accountId,ctx.meOf(c.accountId).admin);
      }catch{/* Clear the previous view on storage/authorization failure. */}
      ctx.sendTo(c,{t:'queue',state:{maxWorkers:0,tasks:[],controlled}});
    }
  },3000);
  const resync = setInterval(() => {
    for (const c of clients.values()) {
      if (!c.stale.size || c.ws.bufferedAmount > SLOW_CLIENT_BYTES / 8) continue;
      for (const wid of c.stale) {
        const floor=ctx.workerFloor(wid);
        const observe=!!floor&&managedOffice(ctx.cfg.dataDir,floor.id);
        if(observe&&floor&&(floor!==ctx.floorOf(c)||(!ctx.meOf(c.accountId).admin&&(!c.accountId||floor.workers.ownerOf(wid)!==c.accountId))))continue;
        const snap = c.attached.has(wid) ? floor?.workers.attach(wid, c.id, c.peer.name,observe) : undefined;
        if (snap) ctx.sendTo(c, { t: 'term.snapshot', workerId: wid, ...snap,...(observe?{readOnly:true}:{}) });
      }
      c.stale.clear();
    }
  }, 1000);

  // Drop dead connections so ghosts don't linger in the office.
  // Also signs out anyone `agent-office accounts` revoked, and passes on role changes made there.
  const heartbeat = setInterval(() => {
    let accountsMoved = false;
    for (const c of clients.values()) {
      if (!c.isAlive) {
        c.ws.terminate();
        continue;
      }
      if (!c.out && (!ctx.stillIn(c) || c.admin !== ctx.meOf(c.accountId).admin)) accountsMoved = true;
      c.isAlive = false;
      c.ws.ping();
    }
    if (accountsMoved) ctx.accountsChanged();
  }, 20_000);

  return () => {
    clearInterval(heartbeat);
    clearInterval(boards);
    clearInterval(resync);
  };
}
