import { createHash } from 'node:crypto';
import { check, LIMITS, type OfficeBinding, type Provider, type RequestRow, type TrackerFacts } from './contract.js';

/** Pinned destination, redirects forbidden. Read token belongs to this backend, never to the adapter. */
export class RequestForgejo implements Provider {
  constructor(private server: string, private token: ()=>string, private owner?: (b:OfficeBinding,instance:string)=>Promise<void>,
    private fetcher: typeof fetch = fetch) {
    const url=new URL(server);check(url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==='/','INVALID_TRACKER_SERVER');
  }
  private async api(b: OfficeBinding, suffix: string, method='GET', body?:object):Promise<any> {
    check(b.server===this.server&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(b.repository),'TRACKER_BINDING_MISMATCH');
    const response=await this.fetcher(new URL('/api/v1/repos/'+b.repository+suffix,this.server),{
      method,headers:{Authorization:'token '+this.token(),'Content-Type':'application/json'},redirect:'error',
      signal:AbortSignal.timeout(LIMITS.timeoutMs),...(body?{body:JSON.stringify(body)}:{})});
    check(response.ok,'TRACKER_UNAVAILABLE',503);
    const reader=response.body?.getReader();check(reader,'TRACKER_UNAVAILABLE',503);
    const chunks:Uint8Array[]=[];let size=0;
    try { for(;;){const r=await reader.read();if(r.done)break;size+=r.value.length;check(size<=1_048_576,'TRACKER_RESPONSE_LIMIT',503);chunks.push(r.value);} }
    finally { await reader.cancel(); }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  private facts(b:OfficeBinding,i:any):TrackerFacts {
    check(Number.isSafeInteger(i.id)&&Number.isSafeInteger(i.number)&&['open','closed'].includes(i.state),'TRACKER_RESPONSE_INVALID',503);
    return {issueId:i.id,number:i.number,state:i.state,observedAt:Date.now(),repositoryId:b.repositoryId,server:b.server,
      marker:/<!-- aop-request:([a-f0-9-]{36}) -->/.exec(String(i.body??''))?.[1]??''};
  }
  async assertOwner(b:OfficeBinding,instance:string) {
    check(b.owner.instance===instance&&this.owner,'PROVIDER_FENCING_NOT_ATTESTED',409);
    const repository=await this.api(b,'');check(repository.id===b.repositoryId&&repository.private===true,'TRACKER_BINDING_MISMATCH',409);
    await this.owner(b,instance);
  }
  async issue(b:OfficeBinding,number:number) {
    check(Number.isSafeInteger(number)&&number>0,'INVALID_ISSUE');
    const repo=await this.api(b,'');check(repo.id===b.repositoryId&&repo.private===true,'TRACKER_BINDING_MISMATCH',409);
    const issue=await this.api(b,'/issues/'+number);check(!issue.pull_request,'INVALID_ISSUE');return this.facts(b,issue);
  }
  async findIssue(b:OfficeBinding,marker:string) {
    const repository=await this.api(b,'');check(repository.id===b.repositoryId&&repository.private===true,'TRACKER_BINDING_MISMATCH',409);
    const found:TrackerFacts[]=[];
    for(let page=1;page<=20;page++) {
      const rows=await this.api(b,'/issues?state=all&type=issues&limit=50&page='+page);check(Array.isArray(rows),'TRACKER_RESPONSE_INVALID',503);
      found.push(...rows.filter(i=>String(i.body??'').includes('<!-- aop-request:'+marker+' -->')).map(i=>this.facts(b,i)));
      if(rows.length<50)return found;
    }
    throw new Error('RECONCILIATION_LIMIT');
  }
  async createIssue(b:OfficeBinding,marker:string,title:string) {
    await this.assertOwner(b,b.owner.instance);
    return this.facts(b,await this.api(b,'/issues','POST',{title,body:'<!-- aop-request:'+marker+' -->'}));
  }
  async openPr(b:OfficeBinding,sha:string,marker:string):Promise<{id:number;sha:string;state:'open'}> {
    await this.assertOwner(b,b.owner.instance);
    check(/^[a-f0-9-]{36}\/attempt\/[1-9][0-9]*$/.test(marker),'INVALID_PR_MARKER');
    const head='aop/'+marker,branch=await this.api(b,'/branches/'+encodeURIComponent(head));
    check(branch.commit?.id===sha,'ARTIFACT_CHANGED',409);
    const repo=await this.api(b,'');check(repo.id===b.repositoryId,'TRACKER_BINDING_MISMATCH',409);
    const existing=await this.api(b,'/pulls?state=all&limit=50');check(Array.isArray(existing)&&existing.length<50,'RECONCILIATION_LIMIT',409);
    const matches=existing.filter(p=>p.head?.ref===head);check(matches.length<=1,'REMOTE_OUTCOME_UNCERTAIN',409);
    const p=matches[0]??await this.api(b,'/pulls','POST',{head,base:repo.default_branch,title:'Office request '+marker,body:'<!-- aop-pr:'+marker+' -->'});
    check(p.state==='open'&&p.head?.sha===sha,'ARTIFACT_CHANGED',409);return {id:p.number,sha,state:'open'};
  }
  async closePr(b:OfficeBinding,number:number,sha:string) {
    await this.assertOwner(b,b.owner.instance);const pr=await this.api(b,'/pulls/'+number);
    check(pr.state==='open'&&pr.head?.sha===sha,'ARTIFACT_CHANGED',409);await this.api(b,'/pulls/'+number,'PATCH',{state:'closed'});
    check((await this.api(b,'/pulls/'+number)).state==='closed','CLOSE_NOT_VERIFIED',409);
  }
  async verifyPublication(b:OfficeBinding,artifact:NonNullable<RequestRow['artifact']>,pr:NonNullable<RequestRow['pr']>) {
    const p=await this.api(b,'/pulls/'+pr.id);if(!p.merged||p.head?.sha!==artifact.sha||pr.sha!==artifact.sha)return false;
    const repo=await this.api(b,''),branch=await this.api(b,'/branches/'+encodeURIComponent(repo.default_branch));
    if(repo.id!==b.repositoryId||branch.commit?.id!==p.merge_commit_sha)return false;
    const file=await this.api(b,'/contents/'+artifact.path.split('/').map(encodeURIComponent).join('/')+'?ref='+encodeURIComponent(p.merge_commit_sha));
    check(file.encoding==='base64'&&typeof file.content==='string','PUBLICATION_NOT_VERIFIED',409);
    return createHash('sha256').update(Buffer.from(file.content,'base64')).digest('hex')===artifact.digest;
  }
}
