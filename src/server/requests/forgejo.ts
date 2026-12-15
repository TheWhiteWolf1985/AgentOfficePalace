import { createHash } from 'node:crypto';
import { check,LIMITS,RequestError,type OfficeBinding, type Provider, type RequestRow, type TrackerFacts } from './contract.js';
import { authorizeRequestEffect } from './effects.js';
import type { RequestStore } from './store.js';
import { PHASE_KEYS, expectedPhaseLabels } from './phase-labels.js';

interface TrackerLabel { id: number; name: string }

/** Pinned destination, redirects forbidden. Read token belongs to this backend, never to the adapter. */
export class RequestForgejo implements Provider {
  constructor(protected server: string, protected token: ()=>string, protected owner?: (b:OfficeBinding,instance:string)=>Promise<void>,
    protected fetcher: typeof fetch = fetch) {
    const url=new URL(server);check(url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==='/','INVALID_TRACKER_SERVER');
  }
  protected async api(b: OfficeBinding, suffix: string, method='GET', body?:object,missing=false,credential?:()=>string):Promise<any> {
    check(b.server===this.server&&/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(b.repository),'TRACKER_BINDING_MISMATCH');
    if(method!=='GET')authorizeRequestEffect(b);
    const response=await this.fetcher(new URL('/api/v1/repos/'+b.repository+suffix,this.server),{
      method,headers:{Authorization:credential?credential():'token '+this.token(),'Content-Type':'application/json'},redirect:'error',
      signal:AbortSignal.timeout(LIMITS.timeoutMs),...(body?{body:JSON.stringify(body)}:{})});
    if(missing&&method==='GET'&&response.status===404){await response.body?.cancel();return undefined;}
    if(!response.ok){
      if(response.status===405&&method==='POST'&&suffix.endsWith('/merge')){
        const reader=response.body?.getReader();let size=0;const chunks:Uint8Array[]=[];
        try{if(reader)for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;check(size<=4096,'TRACKER_UNAVAILABLE',503);chunks.push(part.value);}}finally{await reader?.cancel();}
        let detail:any;try{detail=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{}
        if(detail?.message==='Please try again later')throw new RequestError('PROVIDER_MERGE_NOT_READY',409);
      }else await response.body?.cancel();
      throw new RequestError('TRACKER_UNAVAILABLE',503);
    }
    if(response.status===204)return undefined;
    const reader=response.body?.getReader();check(reader,'TRACKER_UNAVAILABLE',503);
    const chunks:Uint8Array[]=[];let size=0;
    try { for(;;){const r=await reader.read();if(r.done)break;size+=r.value.length;check(size<=1_048_576,'TRACKER_RESPONSE_LIMIT',503);chunks.push(r.value);} }
    finally { await reader.cancel(); }
    const raw=Buffer.concat(chunks).toString('utf8');return raw.trim()?JSON.parse(raw):undefined;
  }
  private facts(b:OfficeBinding,i:any):TrackerFacts {
    check(Number.isSafeInteger(i.id)&&Number.isSafeInteger(i.number)&&['open','closed'].includes(i.state),'TRACKER_RESPONSE_INVALID',503);
    return {issueId:i.id,number:i.number,state:i.state,observedAt:Date.now(),repositoryId:b.repositoryId,server:b.server,
      marker:/^<!-- aop-request:([a-f0-9-]{36}) -->/.exec(String(i.body??''))?.[1]??'',
      contentHash:createHash('sha256').update(JSON.stringify([String(i.title??''),String(i.body??'')])).digest('hex')};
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
      found.push(...rows.map(i=>this.facts(b,i)).filter(i=>i.marker===marker));
      if(rows.length<50)return found;
    }
    throw new Error('RECONCILIATION_LIMIT');
  }
  async createIssue(b:OfficeBinding,marker:string,title:string,details?:{criteria:string[];policyHash:string}) {
    await this.assertOwner(b,b.owner.instance);
    const body='<!-- aop-request:'+marker+' -->'+(details?'\n\nPolicy: `'+details.policyHash+'`\n\nSuccess criteria:\n'+details.criteria.map(c=>'- '+c).join('\n'):'');
    const labels=b.policy.issueLabels?[(await this.phaseLabelIds(b)).get(b.policy.issueLabels.intake)!]:undefined;
    return this.facts(b,await this.api(b,'/issues','POST',{title,body,...(labels?{labels}:{})}));
  }
  private parseLabels(value: unknown):TrackerLabel[] {
    check(Array.isArray(value)&&value.every(label=>label&&Number.isSafeInteger(label.id)&&label.id>0&&typeof label.name==='string'),
      'TRACKER_PHASE_RESPONSE_INVALID',503);
    check(new Set(value.map(label=>label.id)).size===value.length,'TRACKER_PHASE_RESPONSE_INVALID',503);
    return value;
  }
  async phaseLabelIds(b:OfficeBinding) {
    const policy=b.policy.issueLabels;check(policy,'INVALID_TRACKER_PHASE_POLICY',409);
    const required=new Set([...PHASE_KEYS.map(key=>policy[key]),policy.blocked]),result=new Map<string,number>();
    for(let page=1;page<=4;page++){
      const labels=this.parseLabels(await this.api(b,'/labels?limit=50&page='+page));
      for(const label of labels)if(required.has(label.name)){
        check(!result.has(label.name),'TRACKER_PHASE_LABEL_DUPLICATE',409);result.set(label.name,label.id);
      }
      if(labels.length<50){
        check(result.size===required.size,'TRACKER_PHASE_LABELS_MISSING',409);return result;
      }
    }
    throw new RequestError('TRACKER_PHASE_LABEL_LIMIT',409);
  }
  async syncIssuePhase(b:OfficeBinding,row:RequestRow) {
    const desired=expectedPhaseLabels(b,row),policy=b.policy.issueLabels;
    if(!policy||!desired.length||!row.issue)return false;
    check(row.office===b.id&&row.issue.repositoryId===b.repositoryId&&row.issue.server===b.server&&
      Number.isSafeInteger(row.issue.number)&&row.issue.number>0,'TRACKER_BINDING_MISMATCH',409);
    const endpoint='/issues/'+row.issue.number;
    const managed=(x:TrackerLabel)=>x.name.startsWith(policy.prefix)||x.name===policy.blocked;
    const labelNamesMatch=(labels:TrackerLabel[])=>JSON.stringify(labels.filter(managed).map(x=>x.name).sort())===JSON.stringify([...desired].sort());
    const load=async()=>{
      const data=await this.api(b,endpoint),facts=this.facts(b,data);
      check(!data.pull_request&&facts.issueId===row.issue!.issueId&&facts.number===row.issue!.number&&
        facts.state==='open'&&facts.contentHash===row.issue!.contentHash&&
        (row.linkedIssue!==undefined||facts.marker===row.id),'TRACKER_BINDING_MISMATCH',409);
      return this.parseLabels(data.labels);
    };
    if(labelNamesMatch(await load()))return false;
    const ids=await this.phaseLabelIds(b);
    await this.assertOwner(b,b.owner.instance);
    const before=await load();
    if(labelNamesMatch(before))return false;
    const keep=before.filter(x=>!managed(x)).map(x=>x.id);
    await this.api(b,endpoint+'/labels','PUT',{labels:[...keep,...desired.map(name=>ids.get(name)!)]});
    const observed=await load();
    check(labelNamesMatch(observed)&&keep.every(id=>observed.some(x=>x.id===id)),'TRACKER_PHASE_NOT_VERIFIED',409);
    return true;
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
    const closed=await this.api(b,'/pulls/'+number);check(closed.state==='closed'&&closed.head?.sha===sha,'CLOSE_NOT_VERIFIED',409);
  }
  async verifyPublication(b:OfficeBinding,artifact:NonNullable<RequestRow['artifact']>,pr:NonNullable<RequestRow['pr']>) {
    const p=await this.api(b,'/pulls/'+pr.id);if(!p.merged||p.head?.sha!==artifact.sha||pr.sha!==artifact.sha)return false;
    const repo=await this.api(b,''),branch=await this.api(b,'/branches/'+encodeURIComponent(repo.default_branch));
    if(repo.id!==b.repositoryId||branch.commit?.id!==p.merge_commit_sha)return false;
    const file=await this.api(b,'/contents/'+artifact.path.split('/').map(encodeURIComponent).join('/')+'?ref='+encodeURIComponent(p.merge_commit_sha));
    check(file.encoding==='base64'&&typeof file.content==='string','PUBLICATION_NOT_VERIFIED',409);
    return createHash('sha256').update(Buffer.from(file.content,'base64')).digest('hex')===artifact.digest;
  }
  async readArtifact(b:OfficeBinding,artifact:NonNullable<RequestRow['artifact']>) {
    check(/^[a-f0-9]{40,64}$/.test(artifact.sha)&&/^documents\/[a-f0-9-]{36}\.md$/.test(artifact.path),'INVALID_ARTIFACT');
    const file=await this.api(b,'/contents/'+artifact.path+'?ref='+artifact.sha);
    check(file.encoding==='base64'&&typeof file.content==='string','ARTIFACT_CONTENT_UNAVAILABLE',409);
    const bytes=Buffer.from(file.content,'base64');
    check(bytes.length<=16_384&&createHash('sha256').update(bytes).digest('hex')===artifact.digest,'ARTIFACT_CHANGED',409);
    const content=new TextDecoder('utf-8',{fatal:true}).decode(bytes);return content;
  }
  async stageArtifact(b:OfficeBinding,request:string,attempt:number,file:string,content:string,expected?:RequestRow['artifact']) {
    await this.assertOwner(b,b.owner.instance);
    check(/^[a-f0-9-]{36}$/.test(request)&&Number.isSafeInteger(attempt)&&attempt>0&&file==='documents/'+request+'.md'&&Buffer.byteLength(content)<=65_536,'INVALID_ARTIFACT');
    const repo=await this.api(b,''),branch='aop/'+request+'/attempt/'+attempt;
    if(expected){
      const current=await this.api(b,'/branches/'+encodeURIComponent(branch));
      check(expected.path===file&&current.commit?.id===expected.sha,'ARTIFACT_CHANGED',409);
    }
    const previous=await this.api(b,'/contents/'+file+'?ref='+encodeURIComponent(expected?.sha??repo.default_branch),'GET',undefined,!expected);
    const result=await this.api(b,'/contents/'+file,previous?'PUT':'POST',{branch:expected?branch:repo.default_branch,...(expected?{}:{new_branch:branch}),
      ...(previous?{sha:previous.sha}:{}),message:'Office request '+request+' attempt '+attempt,content:Buffer.from(content).toString('base64')});
    check(/^[a-f0-9]{40,64}$/.test(result.commit?.sha),'TRACKER_RESPONSE_INVALID',503);
    if(expected){
      const commit=await this.api(b,'/git/commits/'+result.commit.sha);
      check(commit.parents?.length===1&&commit.parents[0].sha===expected.sha,'ARTIFACT_CHANGED',409);
    }
    return {sha:result.commit.sha as string,path:file,digest:createHash('sha256').update(content).digest('hex')};
  }
  async mergePr(b:OfficeBinding,pr:NonNullable<RequestRow['pr']>) {
    await this.assertOwner(b,b.owner.instance);const p=await this.api(b,'/pulls/'+pr.id);
    check(p.state==='open'&&p.head?.sha===pr.sha&&!p.merged,'ARTIFACT_CHANGED',409);
    await this.api(b,'/pulls/'+pr.id+'/merge','POST',{Do:'merge',head_commit_id:pr.sha});
    const after=await this.api(b,'/pulls/'+pr.id);check(after.merged&&after.head?.sha===pr.sha,'MERGE_NOT_VERIFIED',409);
  }
  async closeIssue(b:OfficeBinding,issue:TrackerFacts) {
    await this.assertOwner(b,b.owner.instance);const current=await this.issue(b,issue.number);
    check(current.issueId===issue.issueId&&current.state==='open','TRACKER_BINDING_MISMATCH',409);
    await this.api(b,'/issues/'+issue.number,'PATCH',{state:'closed'});const after=await this.issue(b,issue.number);
    check(!issue.contentHash||issue.contentHash===after.contentHash,'TRACKER_CONTENT_CHANGED',409);return after;
  }
  async recordNote(b:OfficeBinding,number:number,marker:string,note:string,mayCreate:boolean,kind:'clarification'|'link'|'delivery'|'rejection'='clarification') {
    check(/^[a-f0-9-]{36}$/.test(marker)&&note.length<=20_000,'INVALID_NOTE');
    const prefix='<!-- aop-'+kind+':'+marker+' -->\n',body=prefix+note;
    const found:{body:string}[]=[];
    for(let page=1;page<=20;page++) {
      const comments=await this.api(b,'/issues/'+number+'/comments?limit=50&page='+page);check(Array.isArray(comments),'TRACKER_RESPONSE_INVALID',503);
      found.push(...comments.filter(c=>String(c.body??'').startsWith(prefix)));
      if(comments.length<50){
        if(found.length){check(found.length===1&&found[0].body===body,'REMOTE_OUTCOME_UNCERTAIN',409);return;}
        check(mayCreate,'REMOTE_OUTCOME_UNCERTAIN',409);await this.assertOwner(b,b.owner.instance);
        const created=await this.api(b,'/issues/'+number+'/comments','POST',{body});check(created.body===body,'TRACKER_RESPONSE_INVALID',503);return;
      }
    }
    throw Error('RECONCILIATION_LIMIT');
  }
  /** Startup/restore is read-only until remote effects are accounted for by the retained ledger. */
  async auditLedger(b:OfficeBinding,store:RequestStore) {
    const known=store.audit(b.id),byId=new Map(known.map(item=>[item.row.id,item]));
    check(known.every(item=>item.effects.every(e=>e.operation==='notify-chief'||b.policy.publication==='verified-git-target'&&e.operation==='publish'||e.state!=='started'&&e.state!=='uncertain')),'RECOVERY_REQUIRED',409);
    const pages=async(suffix:string)=>{
      const result:any[]=[];
      for(let page=1;page<=3;page++) {
        const rows=await this.api(b,suffix+(suffix.includes('?')?'&':'?')+'limit=50&page='+page);
        check(Array.isArray(rows),'TRACKER_RESPONSE_INVALID',503);result.push(...rows);
        check(result.length<=100,'RECOVERY_INVENTORY_LIMIT',409);if(rows.length<50)return result;
      }
      throw Error('RECOVERY_INVENTORY_LIMIT');
    };
    const issues=(await pages('/issues?state=all&type=issues')).filter(i=>!i.pull_request),remote=new Map<string,TrackerFacts>();
    for(const issue of issues) {
      const facts=this.facts(b,issue),notes=await pages('/issues/'+facts.number+'/comments');
      const links=notes.map(n=>/^<!-- aop-link:([a-f0-9-]{36}) -->/.exec(String(n.body??''))?.[1]).filter(Boolean);
      check(links.length<=1,'REMOTE_OUTCOME_UNCERTAIN',409);const request=links[0]??facts.marker;if(!request)continue;
      const item=byId.get(request);check(item&&!remote.has(request),'RESTORE_WOULD_FORGET_REQUEST',409);remote.set(request,facts);
      if(links.length)check(item.row.linkedIssue===facts.number,'TRACKER_BINDING_MISMATCH',409);
      check(!item.row.issue||item.row.issue.issueId===facts.issueId,'TRACKER_BINDING_MISMATCH',409);
      check(!item.row.issue?.contentHash||item.row.issue.contentHash===facts.contentHash,'TRACKER_CONTENT_CHANGED',409);
      check(facts.state!=='closed'||item.row.delivery,'CLOSED_WITHOUT_ATTESTED_DELIVERY',409);
      for(const note of notes) {
        const marker=/^<!-- aop-clarification:([a-f0-9-]{36}) -->/.exec(String(note.body??''))?.[1];
        if(marker)check(item.effects.some(e=>e.id===marker&&e.operation==='clarify'),'RESTORE_WOULD_FORGET_CLARIFICATION',409);
        const rejection=/^<!-- aop-rejection:([a-f0-9-]{36}) -->/.exec(String(note.body??''))?.[1];
        if(rejection)check(item.effects.some(e=>e.id===rejection&&e.operation==='document-reject'),'RESTORE_WOULD_FORGET_REJECTION',409);
      }
    }
    for(const item of known)if(item.row.issue)check(remote.has(item.row.id),'TRACKER_REQUEST_MISSING',409);
    const pulls=await pages('/pulls?state=all');
    for(const pull of pulls) {
      const match=/^aop\/([a-f0-9-]{36})\/attempt\/([1-9][0-9]*)$/.exec(pull.head?.ref??'');if(!match)continue;
      const item=byId.get(match[1]);check(item&&Number(match[2])<=item.row.attempt,'RESTORE_WOULD_FORGET_PR',409);
      if(item.row.pr&&item.row.pr.id===pull.number)check(item.row.pr.sha===pull.head.sha&&
        (item.row.pr.state==='merged'?pull.merged:!pull.merged&&item.row.pr.state===pull.state),'RECOVERY_REQUIRED',409);
      else if(pull.merged)check(item.effects.some(e=>e.operation==='merge-pr'&&e.state==='done'&&JSON.parse(e.payload).number===pull.number&&JSON.parse(e.payload).sha===pull.head.sha),'RESTORE_WOULD_FORGET_MERGE',409);
      else check(pull.state==='closed'&&Number(match[2])<item.row.attempt,'RESTORE_WOULD_FORGET_PR',409);
    }
    for(const branch of await pages('/branches')) {
      const match=/^aop\/([a-f0-9-]{36})\/attempt\/([1-9][0-9]*)$/.exec(branch.name??'');if(!match)continue;
      const item=byId.get(match[1]);check(item&&Number(match[2])<=item.row.attempt,'RESTORE_WOULD_FORGET_ARTIFACT',409);
      if(Number(match[2])===item.row.attempt)check(item.row.artifact?.sha===branch.commit?.id,'RESTORE_WOULD_FORGET_ARTIFACT',409);
    }
    return {requests:known.length,verifiedAt:Date.now()};
  }
}
