import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { RequestAuthority, machineGrant, fingerprint } from '../../src/server/requests/security.js';
import { documentationPolicy, policyHash } from '../../src/server/requests/policy.js';
import { RequestStore } from '../../src/server/requests/store.js';
import { OfficeRequests, type Caller } from '../../src/server/requests/service.js';
import type { Gates, OfficeBinding, Provider, RequestRow, TrackerFacts } from '../../src/server/requests/contract.js';

export const OPEN_TEST_GATES:Gates={providerFence:true,providerGuards:true,allIngresses:true,recovery:true,policyMapping:true,distribution:true};
/** Deterministic contract double. This is not a Forgejo isolation/ownership qualification. */
export class TrackerDouble implements Provider {
  issues:TrackerFacts[]=[];prs:{id:number;sha:string;state:'open'|'closed'}[]=[];creates=0;lose=false;fail=false;published=false;
  owner={instance:'test-instance',generation:1};
  async assertOwner(b:OfficeBinding,instance:string){if(this.owner.instance!==instance||this.owner.generation!==b.owner.generation)throw Error('FENCED');}
  async findIssue(_b:OfficeBinding,marker:string){return this.issues.filter(i=>i.marker===marker).map(i=>({...i}));}
  async createIssue(b:OfficeBinding,marker:string,_title:string){
    this.creates++;if(this.fail)throw Error('UNREACHABLE');const i:TrackerFacts={issueId:this.creates,number:this.creates,state:'open',observedAt:100,repositoryId:b.repositoryId,server:b.server,marker};
    this.issues.push(i);if(this.lose){this.lose=false;throw Error('RESPONSE_LOST');}return {...i};
  }
  async issue(_b:OfficeBinding,number:number){const i=this.issues.find(i=>i.number===number);if(!i)throw Error('NOT_FOUND');return {...i};}
  async openPr(_b:OfficeBinding,sha:string,_marker:string){const p={id:this.prs.length+1,sha,state:'open' as const};this.prs.push(p);return p;}
  async closePr(_b:OfficeBinding,number:number,sha:string){const p=this.prs.find(p=>p.id===number);if(!p||p.sha!==sha)throw Error('CHANGED');p.state='closed';}
  async verifyPublication(_b:OfficeBinding,_artifact:NonNullable<RequestRow['artifact']>){return this.published;}
}
export function requestFixture(t:TestContext,open=true) {
  const dir=mkdtempSync(path.join(tmpdir(),'aop-request-'));
  const instance='test-instance';let now=100;
  const binding:OfficeBinding={id:'documents',name:'Synthetic documentation',chief:'chief',provider:'forgejo',server:'https://forgejo.invalid',
    repositoryId:1,repository:'test/documents',owner:{instance,generation:1},policy:documentationPolicy()};
  const alice=machineGrant(instance,'alice',['documents'],['discover','read','submit','clarify'],now);
  const bob=machineGrant(instance,'bob',['documents'],['discover','read','submit','clarify'],now);
  const grants=[alice.grant,bob.grant];const authority=new RequestAuthority(instance,()=>grants,()=>now);
  const file=path.join(dir,'requests.sqlite3');const store=new RequestStore(file,instance,false,()=>now);
  t.after(()=>{if(store.db.open)store.close();rmSync(dir,{recursive:true,force:true});});
  const provider=new TrackerDouble();const service=new OfficeRequests(instance,authority,[binding],provider,store,open?OPEN_TEST_GATES:undefined,()=>now);
  const caller:Caller={token:alice.token,instance,contract:'1'};
  const submit=(extra:Record<string,unknown>={},who=caller)=>service.call('submit',{office:'documents',title:'Synthetic document',criteria:['valid Markdown'],
    key:'request-1',policyHash:policyHash(binding.policy),...extra},who) as Promise<{request:string;replay:boolean}>;
  return {dir,instance,binding,grants,alice,bob,authority,store,provider,service,caller,submit,file,setNow:(n:number)=>{now=n;},
    actor:(id:string,role:'chief'|'analyst'|'editor'|'writer')=>({id,office:'documents',role,authorized:()=>true}),
    artifact:{sha:'a'.repeat(40),path:'documentation/test.md',digest:fingerprint('# Synthetic\n')}};
}
