import { check, LIMITS, type OfficeBinding } from './contract.js';

/** Read-only audit credential of a dedicated, non-admin, single-repository owner. */
export class ForgejoProtection {
  constructor(private server:string,private auditToken:()=>string,private controller:string,private administrativeOwner:string,
    private fetcher:typeof fetch=fetch,private organization?:{auditor:string;owners:string[]}) {}
  private async get(b:OfficeBinding,suffix:string,global=false):Promise<any> {
    check(b.server===this.server&&/^[\w.-]+\/[\w.-]+$/.test(b.repository),'TRACKER_BINDING_MISMATCH');
    const response=await this.fetcher(new URL('/api/v1'+(global?suffix:'/repos/'+b.repository+suffix),this.server),{
      headers:{Authorization:'token '+this.auditToken()},redirect:'error',signal:AbortSignal.timeout(LIMITS.timeoutMs)});
    check(response.ok,'PROVIDER_PROTECTION_UNAVAILABLE',503);
    const reader=response.body?.getReader();check(reader,'PROVIDER_PROTECTION_UNAVAILABLE',503);const chunks:Uint8Array[]=[];let size=0;
    try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;check(size<=262_144,'PROVIDER_PROTECTION_LIMIT',503);chunks.push(part.value);}}
    finally{await reader.cancel();}return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  async assert(b:OfficeBinding) {
    const auditor=await this.get(b,'/user',true),owned=await this.get(b,'/user/repos?limit=2',true);
    check(auditor.login===(this.organization?.auditor??this.administrativeOwner)&&!auditor.is_admin&&Array.isArray(owned)&&owned.length===1&&owned[0].id===b.repositoryId,
      'UNSAFE_PROVIDER_AUDITOR',409);
    const repo=await this.get(b,'');
    check(repo.id===b.repositoryId&&repo.private===true&&repo.owner?.login===this.administrativeOwner&&!repo.owner?.is_admin,
      'UNSAFE_PROVIDER_OWNER',409);
    // The pilot audits one dedicated owner/organization and one repository, never arbitrary existing teams.
    const org=await this.fetcher(new URL('/api/v1/orgs/'+encodeURIComponent(this.administrativeOwner),this.server),{
      headers:{Authorization:'token '+this.auditToken()},redirect:'error',signal:AbortSignal.timeout(LIMITS.timeoutMs)});
    await org.body?.cancel();check(org.status===(this.organization?200:404),'PROVIDER_ORGANIZATION_UNSUPPORTED',409);
    const administrativeUsers=this.organization?.owners??[this.administrativeOwner];
    if(this.organization) {
      check(administrativeUsers.length>0&&new Set(administrativeUsers).size===administrativeUsers.length,'UNSAFE_ORGANIZATION_OWNERS',409);
      const teams=await this.get(b,'/teams?limit=50');check(Array.isArray(teams)&&teams.length<50,'PROVIDER_PROTECTION_LIMIT',409);
      const owners=teams.filter(t=>t.name==='Owners');check(owners.length===1,'UNSAFE_ORGANIZATION_OWNERS',409);
      for(const team of teams) {
        check(Number.isSafeInteger(team.id),'PROVIDER_PERMISSION_UNKNOWN',409);
        if(team.name==='Owners') {
          const users=await this.get(b,'/teams/'+team.id+'/members?limit=50',true);
          check(Array.isArray(users)&&users.length<50&&JSON.stringify(users.map(u=>u.login).sort())===JSON.stringify([...administrativeUsers].sort()),'UNSAFE_ORGANIZATION_OWNERS',409);
        }else{
          check(!team.includes_all_repositories&&!team.can_create_org_repo&&team.permission==='read'&&
            Object.values(team.units_map??{}).every(value=>value==='read'||value==='none'),'UNGUARDED_PROVIDER_TEAM',409);
        }
      }
    }
    const collaborators=await this.get(b,'/collaborators?limit=50');
    check(Array.isArray(collaborators)&&collaborators.length<50,'PROVIDER_PROTECTION_LIMIT',409);
    const writers:string[]=[];
    for(const user of collaborators) {
      check(typeof user.login==='string'&&!user.is_admin,'UNGUARDED_PROVIDER_WRITER',409);
      const permission=await this.get(b,'/collaborators/'+encodeURIComponent(user.login)+'/permission');
      check(['read','write','admin','owner'].includes(permission.permission),'PROVIDER_PERMISSION_UNKNOWN',409);
      if(!administrativeUsers.includes(user.login)&&permission.permission!=='read') {
        check(permission.permission==='write','UNGUARDED_PROVIDER_WRITER',409);writers.push(user.login);
      }
    }
    check(writers.length===1&&writers[0]===this.controller,
      'UNGUARDED_PROVIDER_WRITER',409);
    const protections=await this.get(b,'/branch_protections');
    check(Array.isArray(protections)&&protections.length===2,'UNSAFE_BRANCH_PROTECTION',409);
    for(const branch of [repo.default_branch,'aop-control']) {
      const rule=protections.find(r=>(r.rule_name??r.branch_name)===branch);
      check(rule&&rule.enable_push&&rule.enable_push_whitelist&&rule.enable_merge_whitelist&&rule.apply_to_admins&&
        JSON.stringify(rule.push_whitelist_usernames)===JSON.stringify([this.controller])&&
        JSON.stringify(rule.merge_whitelist_usernames)===JSON.stringify([this.controller])&&
        !rule.push_whitelist_teams?.length&&!rule.merge_whitelist_teams?.length&&!rule.push_whitelist_deploy_keys,
        'UNSAFE_BRANCH_PROTECTION',409);
    }
    return {repositoryId:repo.id,controller:this.controller,verifiedAt:Date.now()};
  }
}
