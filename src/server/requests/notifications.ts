import { check,type OfficeBinding,type RequestRow } from './contract.js';
import type { RequestStore,Effect } from './store.js';

export interface ChiefNotification {
  ready(binding:OfficeBinding):boolean;
  deliver(binding:OfficeBinding,prompt:string):boolean;
}
/** Durable notification, never acceptance or completion. An uncertain delivery is not blindly repeated. */
export class RequestNotifications {
  constructor(private store:RequestStore,private binding:OfficeBinding,private target:ChiefNotification) {}
  deliver(row:RequestRow,effect:Effect,reauthorize:()=>void) {
    check(effect.operation==='notify-chief'&&effect.request_id===row.id,'INVALID_NOTIFICATION');
    if(effect.state!=='prepared')return;
    const publication=JSON.parse(effect.payload).action==='publication';
    if(publication?row.execution!=='publishing'||row.publication?.state!=='verified'||!!row.delivery:!['awaiting-chief','stopped'].includes(row.execution))return;
    if(!row.issue)return;
    if(this.store.effects(row.id).some(e=>e.operation!=='notify-chief'&&e.state!=='done'))return;
    reauthorize();if(!this.target.ready(this.binding)){
      if(publication)return; // A busy chief may already be awaiting the publication; keep the notification pending.
      if(row.blocked?.code!=='CHIEF_UNAVAILABLE')this.store.update(row.id,row.sequence,'chief-unavailable',r=>{r.blocked={code:'CHIEF_UNAVAILABLE',at:Date.now()};});return;
    }
    check(this.store.claimEffect(effect.id),'REQUEST_IN_FLIGHT',409);reauthorize();
    try{
      const prompt='Controlled Office request '+row.id+' revision '+row.revision+'. Use office_request policy and read. '+
        (publication?'The configured target publication is verified. Inspect the receipt and success criteria; the configured chief must attest delivery and complete the same issue. Do not merge again.':
          row.anomaly==='CLARIFICATION_REQUIRES_REVIEW'?'Review the clarification and explicitly adopt it before continuing.':'Take the request only under the approved office policy.');
      if(!this.target.deliver(this.binding,prompt)){this.store.effectState(effect.id,'prepared');return;}
      this.store.db.transaction(()=>{
        this.store.effectState(effect.id,'done');const current=this.store.get(row.id)!;this.store.update(row.id,current.sequence,'chief-notified',r=>{delete r.blocked;});
      }).immediate();
    }catch(error){this.store.effectState(effect.id,'uncertain');throw error;}
  }
}
