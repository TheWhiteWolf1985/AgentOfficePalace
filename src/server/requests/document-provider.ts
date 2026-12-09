import { check, type OfficeBinding, type RequestRow } from './contract.js';
import { RequestForgejo } from './forgejo.js';
import { DocumentGit } from './document-git.js';
import { authorizeRequestEffect } from './effects.js';

export interface ForgejoActor {worker:string;login:string;token:()=>string;role:'chief'|'editor'}
/** Distinct real provider identities held only by the backend, scoped to one repository. */
export class DocumentProvider extends RequestForgejo {
  constructor(server:string,token:()=>string,owner:(b:OfficeBinding,instance:string)=>Promise<void>,readonly git:DocumentGit,
    private actors:()=>ForgejoActor[],fetcher:typeof fetch=fetch){super(server,token,owner,fetcher);}
  private identity(worker:string,role:'chief'|'editor'){
    const matches=this.actors().filter(a=>a.worker===worker&&a.role===role);check(matches.length===1,'PROVIDER_ACTOR_NOT_CONFIGURED',409);return matches[0];
  }
  private async verifiedIdentity(worker:string,role:'chief'|'editor'){
    const actor=this.identity(worker,role),response=await this.fetcher(new URL('/api/v1/user',this.server),{headers:{Authorization:'token '+actor.token()},redirect:'error',signal:AbortSignal.timeout(10_000)});
    check(response.ok&&response.body,'PROVIDER_ACTOR_NOT_CONFIGURED',409);const reader=response.body.getReader(),chunks:Uint8Array[]=[];let count=0;
    try{for(;;){const part=await reader.read();if(part.done)break;count+=part.value.length;check(count<=65536,'TRACKER_RESPONSE_LIMIT',503);chunks.push(part.value);}}finally{await reader.cancel();}
    const user=JSON.parse(Buffer.concat(chunks).toString('utf8'));check(user.login===actor.login&&!user.is_admin,'UNSAFE_PROVIDER_ACTOR',409);return actor;
  }
  async branch(b:OfficeBinding){const repo=await this.api(b,'');check(repo.id===b.repositoryId,'TRACKER_BINDING_MISMATCH',409);return repo.default_branch as string;}
  async head(b:OfficeBinding){return this.git.head(await this.branch(b));}
  async prState(b:OfficeBinding,number:number){return this.api(b,'/pulls/'+number);}
  async openBy(b:OfficeBinding,worker:string,sha:string,marker:string,mayCreate:boolean){
    const actor=await this.verifiedIdentity(worker,'editor');await this.assertOwner(b,b.owner.instance);
    check(/^[a-f0-9-]{36}\/attempt\/[1-9][0-9]*$/.test(marker),'INVALID_PR_MARKER');
    const head='aop/'+marker,branch=await this.api(b,'/branches/'+encodeURIComponent(head));check(branch.commit?.id===sha,'ARTIFACT_CHANGED',409);
    const existing=await this.api(b,'/pulls?state=all&limit=50');check(Array.isArray(existing)&&existing.length<50,'RECONCILIATION_LIMIT',409);
    const matches=existing.filter(p=>p.head?.ref===head);check(matches.length<=1,'REMOTE_OUTCOME_UNCERTAIN',409);
    let p=matches[0];
    if(!p){check(mayCreate,'REMOTE_OUTCOME_UNCERTAIN',409);p=await this.api(b,'/pulls','POST',{head,base:await this.branch(b),title:'Office request '+marker,body:'<!-- aop-pr:'+marker+' -->'},false,actor.token);}
    check(p.state==='open'&&!p.merged&&p.head?.sha===sha&&p.user?.login===actor.login,'PR_IDENTITY_OR_SHA_MISMATCH',409);
    return {id:p.number as number,sha,state:'open' as const,openedBy:worker,creator:actor.login};
  }
  async approveBy(b:OfficeBinding,row:RequestRow,worker:string,mayCreate:boolean){
    const actor=await this.verifiedIdentity(worker,'chief');check(row.pr&&row.pr.creator!==actor.login,'DISTINCT_PR_IDENTITIES_REQUIRED',409);
    await this.assertOwner(b,b.owner.instance);const p=await this.prState(b,row.pr.id);
    check(p.state==='open'&&!p.merged&&p.head?.sha===row.changes?.sha&&p.user?.login===row.pr.creator,'ARTIFACT_CHANGED',409);
    const reviews=await this.api(b,'/pulls/'+row.pr.id+'/reviews?limit=50');check(Array.isArray(reviews)&&reviews.length<50,'RECONCILIATION_LIMIT',409);
    const marker='Office approval '+row.id+' revision '+row.revision+' policy '+row.policyHash;
    const matches=reviews.filter(r=>r.user?.login===actor.login&&r.commit_id===row.changes!.sha&&r.body===marker&&r.state==='APPROVED'&&!r.dismissed&&!r.stale&&r.official);
    check(matches.length<=1,'REMOTE_OUTCOME_UNCERTAIN',409);
    if(matches.length)return matches[0].id as number;
    check(mayCreate,'REMOTE_OUTCOME_UNCERTAIN',409);
    const review=await this.api(b,'/pulls/'+row.pr.id+'/reviews','POST',{event:'APPROVED',commit_id:row.changes!.sha,body:marker},false,actor.token);
    check(review.user?.login===actor.login&&review.commit_id===row.changes!.sha&&review.state==='APPROVED'&&!review.dismissed&&!review.stale&&review.official,'APPROVAL_NOT_VERIFIED',409);return review.id as number;
  }
  async verifyApproval(b:OfficeBinding,row:RequestRow){
    check(row.pr&&row.chiefApproval&&row.changes,'CHIEF_APPROVAL_REQUIRED',409);const actor=this.identity(row.chiefApproval.actor,'chief');
    const r=await this.api(b,'/pulls/'+row.pr.id+'/reviews/'+row.chiefApproval.review);
    check(r.user?.login===actor.login&&r.user.login!==row.pr.creator&&r.state==='APPROVED'&&!r.dismissed&&!r.stale&&r.official&&r.commit_id===row.changes.sha&&
      row.chiefApproval.sha===row.changes.sha&&row.chiefApproval.revision===row.revision&&row.chiefApproval.policyHash===row.policyHash,'CHIEF_APPROVAL_REQUIRED',409);
  }
  async mergeBy(b:OfficeBinding,row:RequestRow,worker:string,mayMerge:boolean){
    const actor=await this.verifiedIdentity(worker,'chief');check(row.pr&&row.changes,'NO_OPEN_PR',409);await this.assertOwner(b,b.owner.instance);await this.verifyApproval(b,row);
    let p=await this.prState(b,row.pr.id);check(p.head?.sha===row.changes.sha&&p.user?.login===row.pr.creator,'ARTIFACT_CHANGED',409);
    if(!p.merged){
      check(mayMerge&&p.state==='open','REMOTE_OUTCOME_UNCERTAIN',409);
      check(await this.head(b)===row.changes.base,'DEFAULT_BRANCH_ADVANCED',409);
      authorizeRequestEffect(b);await this.api(b,'/pulls/'+row.pr.id+'/merge','POST',{Do:'merge',head_commit_id:row.changes.sha},false,actor.token);
      p=await this.prState(b,row.pr.id);
    }
    check(p.merged&&/^[a-f0-9]{40,64}$/.test(p.merge_commit_sha),'MERGE_NOT_VERIFIED',409);
    const head=await this.head(b);check(head===p.merge_commit_sha,'DEFAULT_BRANCH_ADVANCED',409);
    await this.git.verify(row.changes.base,head,row.changes.files);return head as string;
  }
  override async closePr(b:OfficeBinding,number:number,sha:string){
    await this.assertOwner(b,b.owner.instance);const p=await this.prState(b,number);check(!p.merged&&p.head?.sha===sha,'ARTIFACT_CHANGED',409);
    if(p.state!=='closed')await this.api(b,'/pulls/'+number,'PATCH',{state:'closed'});
    const closed=await this.prState(b,number);check(closed.state==='closed'&&!closed.merged&&closed.head?.sha===sha,'CLOSE_NOT_VERIFIED',409);
  }
}
