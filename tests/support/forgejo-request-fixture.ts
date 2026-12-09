import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

/** Explicit dedicated-service fixture; never points to an installed Office Forgejo. */
export async function forgejoRequestFixture(kind:'personal'|'organization'='personal') {
  const file=process.env.AOP_REQUEST_TEST_FORGEJO_ADMIN;
  assert(file);const admin=JSON.parse(readFileSync(file,'utf8'));
  const legacy=file.includes('mcp-qa-20261203/forgejo/admin.json');
  assert(legacy||file.includes('doc-qa-20261209/forgejo/admin.json')&&admin.isolated===true&&admin.server==='https://127.0.0.1:53212/','Only an explicit isolated fixture is permitted');
  const server=legacy?'https://127.0.0.1:53112/':admin.server;
  const basic=(u:string,p:string)=>'Basic '+Buffer.from(u+':'+p).toString('base64');
  const adminAuth=basic(admin.username,admin.password),prefix='req-'+randomBytes(4).toString('hex');
  const users:{login:string;password:string}[]=[];
  async function raw(endpoint:string,method='GET',body?:unknown,auth=adminAuth) {
    return fetch(new URL('/api/v1'+endpoint,server),{method,headers:{Authorization:auth,'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10_000)});
  }
  async function api(endpoint:string,method='GET',body?:unknown,auth=adminAuth) {
    const r=await raw(endpoint,method,body,auth);assert(r.ok,'Fixture API '+method+' '+endpoint+' status '+r.status);
    const s=await r.text();return s?JSON.parse(s):undefined;
  }
  async function user(suffix:string) {
    const login=prefix+'-'+suffix,password=randomBytes(24).toString('base64url');
    await api('/admin/users','POST',{username:login,email:login+'@office.invalid',password,must_change_password:false,send_notify:false});
    users.push({login,password});return {login,password};
  }
  const owner=await user('owner'),controller=await user('controller'),replacement=await user('replacement');
  const ownerAuth=basic(owner.login,owner.password);
  const organization=kind==='organization'?prefix+'-org':undefined;
  if(organization)await api('/orgs','POST',{username:organization,visibility:'private'},ownerAuth);
  const repo=await api(organization?'/orgs/'+organization+'/repos':'/user/repos','POST',{name:'documents',private:true,auto_init:true,default_branch:'main'},ownerAuth);
  const full=repo.full_name;
  await api('/repos/'+full+'/collaborators/'+controller.login,'PUT',{permission:'write'},ownerAuth);
  const actors=[];
  for(let i=0;i<2;i++) {
    const actor=await user('actor'+i);await api('/repos/'+full+'/collaborators/'+actor.login,'PUT',{permission:'read'},ownerAuth);actors.push(actor);
  }
  async function token(u:typeof owner,scopes:string[],repositoryScoped=true) {
    const r=await api('/users/'+u.login+'/tokens','POST',{name:'request-test',scopes,...(repositoryScoped?{repositories:[{owner:full.split('/')[0],name:"documents"}]}:{})},basic(u.login,u.password));return r.sha1 as string;
  }
  const controllerToken=await token(controller,['write:repository','write:issue']);
  const auditToken=await token(owner,['read:repository','read:organization','read:user'],false);
  const actorTokens=[];for(const actor of actors)actorTokens.push(await token(actor,['read:repository','read:issue']));
  async function protect(login:string,edit=false) {
    for(const branch of ['main','aop-control'])await api('/repos/'+full+'/branch_protections'+(edit?'/'+branch:''),edit?'PATCH':'POST',{
      branch_name:branch,rule_name:branch,enable_push:true,enable_push_whitelist:true,push_whitelist_usernames:[login],
      enable_merge_whitelist:true,merge_whitelist_usernames:[login],apply_to_admins:true},ownerAuth);
  }
  async function transfer() {
    // Disable the old login AND every token, remove write permission before permitting the replacement.
    await api('/admin/users/'+controller.login,'PATCH',{login_name:controller.login,source_id:0,prohibit_login:true});
    for(const t of await api('/admin/users/'+controller.login+'/tokens','GET'))
      await api('/admin/users/'+controller.login+'/tokens/'+t.id,'DELETE');
    await api('/repos/'+full+'/collaborators/'+controller.login,'DELETE',undefined,ownerAuth);
    const denied=await raw('/repos/'+full+'/issues','POST',{title:'must not appear'},'token '+controllerToken);assert(!denied.ok);
    await api('/repos/'+full+'/collaborators/'+replacement.login,'PUT',{permission:'write'},ownerAuth);await protect(replacement.login,true);
    return token(replacement,['write:repository','write:issue']);
  }
  async function protectDocumentation(chief:string,editors:string[]){
    for(const login of [chief,...editors])await api('/repos/'+full+'/collaborators/'+login,'PUT',{permission:'write'},ownerAuth);
    await api('/repos/'+full+'/branch_protections','POST',{branch_name:'main',rule_name:'main',enable_push:false,enable_merge_whitelist:true,merge_whitelist_usernames:[chief],apply_to_admins:true,
      required_approvals:1,enable_approvals_whitelist:true,approvals_whitelist_username:[chief],dismiss_stale_approvals:true,block_on_rejected_reviews:true,block_on_outdated_branch:true},ownerAuth);
    await api('/repos/'+full+'/branch_protections','POST',{branch_name:'aop-control',rule_name:'aop-control',enable_push:true,enable_push_whitelist:true,push_whitelist_usernames:[controller.login],
      enable_merge_whitelist:true,merge_whitelist_usernames:[controller.login],apply_to_admins:true},ownerAuth);
  }
  async function restrictedActor(suffix:string){const actor=await user(suffix);await api('/admin/users/'+actor.login,'PATCH',{login_name:actor.login,source_id:0,restricted:true,max_repo_creation:0,allow_create_organization:false,allow_git_hook:false,allow_import_local:false});return actor;}
  return {server,repo,full,owner,organization,controller,replacement,controllerToken,auditToken,actors,actorTokens,api,raw,ownerAuth,protect,transfer,createActor:restrictedActor,token,protectDocumentation,
    cleanup:async()=>{
      await api('/repos/'+full,'DELETE',undefined,ownerAuth);
      if(organization)await api('/orgs/'+organization,'DELETE',undefined,ownerAuth);
      for(const u of users.reverse())await api('/admin/users/'+u.login,'DELETE');
    }};
}
