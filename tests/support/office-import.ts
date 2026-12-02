import { execFileSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import type { TestContext } from 'node:test';
import { Building } from '../../src/server/building.js';
import { AgentRegistry } from '../../src/server/agent-registry.js';
import { connections } from '../../src/server/connections/store.js';
import type { Ctx } from '../../src/server/office/context.js';
import type { PortableOffice } from '../../src/shared/office-package.js';

export function portable():PortableOffice {
  return {formatVersion:1,office:{name:'Documenti',palette:2,wing:1,labels:{'desk-1':{text:'Analisi',color:'#118ab2'}}},agents:
    (['chief','supervisor','operator'] as const).map((role,i)=>({key:'agent-'+(i+1),name:['Capo','Responsabile','Pixel'][i],role,
      deskId:i===0?'chief-desk':'desk-'+i,color:'#123456',appearance:{model:'female',hairstyle:'bun',colors:{skin:'#c29b79'}},
      engine:{provider:'codex',model:{value:i===0?'gpt-6.1-terra':null,source:i===0?'explicit':'destination-default'},effort:{value:'high',source:'explicit'}},
      initialInstructions:'Istruzioni del ruolo '+role}))};
}
/** Fake remote failure modes; SQLite, private credential storage, Git and import orchestration are real. */
export async function importFixture(t:TestContext) {
  const root=mkdtempSync(path.join(os.tmpdir(),'aop-import-')),data=path.join(root,'data'),projects=path.join(root,'projects'),seed=path.join(root,'seed');
  for(const p of [data,projects,seed])mkdirSync(p);
  const git=(...args:string[])=>execFileSync('git',['-C',seed,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','-b','main');writeFileSync(path.join(seed,'README.md'),'# New private repository\n');git('add','.');
  git('-c','user.name=Fixture','-c','user.email=test@office.invalid','-c','commit.gpgsign=false','commit','-m','Initial commit');
  let head=git('rev-parse','HEAD');
  const repos=new Map<string,any>(),users=new Map<string,any>(),teams=new Map<number,any>(),protections=new Map<string,any>();
  const calls:{method:string;url:string}[]=[];
  const faults={deleteRepository:false,deleteAccount:false,failAccount:0,accountPosts:0,branchHead:'',newBranch:false,failInitialHead:false,failTokens:false};let sequence=10;
  const server=http.createServer(async(req,res)=>{
    try {
      const parsed=new URL(req.url!,'http://localhost'),url=parsed.pathname.replace('/api/v1',''),method=req.method!;
      let raw='';for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):undefined;calls.push({method,url});
      const ok=(value:any,status=200)=>{res.writeHead(status,{'content-type':'application/json'}).end(status===204?'':JSON.stringify(value));};
      const no=(status=404)=>ok({error:'fixture'},status);
      let user:any;
      if(req.headers.authorization?.startsWith('Basic ')){
        const [login,password]=Buffer.from(req.headers.authorization.slice(6),'base64').toString().split(':');
        user=users.get(login);if(!user||user.password!==password)return no(401);if(user.prohibit_login)return no(403);
      }else if(!['token writer','token admin'].includes(req.headers.authorization??'') && !(method==='GET'&&req.headers.authorization==='token reader'))return no(403);
      if(url==='/user')return user?ok({id:user.id,login:user.login}):no(403);
      if(url==='/user/repos')return ok([...repos.values()].filter(r=>[...teams.values()].some(t=>t.repos.has(r.id)&&t.members.has(user?.login))));
      if(url==='/user/orgs')return ok([...(user?.org?[{username:'uffici'}]:[]),...(user?.extraOrg?[{username:'other'}]:[])]);
      if(url.startsWith('/orgs/uffici/members/')&&method==='DELETE') {
        const login=url.slice('/orgs/uffici/members/'.length),u=users.get(login);if(!u)return no();
        u.org=false;for(const team of teams.values())team.members.delete(login);return ok(null,204);
      }
      if(url==='/orgs/uffici/repos'&&method==='POST'){
        const full='uffici/'+body.name;if(repos.has(full))return no(409);
        const repo={id:++sequence,full_name:full,private:body.private,description:body.description,default_branch:'main'};repos.set(full,repo);return ok(repo,201);
      }
      const repoMatch=url.match(/^\/repos\/(uffici\/[^/]+)(.*)$/);
      if(repoMatch){const full=repoMatch[1],rest=repoMatch[2],repo=repos.get(full);if(!repo)return no();
        if(!rest){if(method==='DELETE'){if(faults.deleteRepository)return no(503);repos.delete(full);return ok(null,204);}return ok(repo);}
        if(rest==='/contents/README.md'&&method==='POST'){
          if(faults.failInitialHead)return no(503);
          writeFileSync(path.join(seed,'README.md'),Buffer.from(body.content,'base64'));git('add','README.md');
          git('-c','user.name=Fixture','-c','user.email=test@office.invalid','-c','commit.gpgsign=false','commit','--amend','-m',body.message);
          head=git('rev-parse','HEAD');repo.head=head;return ok({commit:{sha:head}},201);
        }
        const commitMatch=rest.match(/^\/git\/commits\/([a-f0-9]{40})$/);
        if(commitMatch){const sha=commitMatch[1];return ok({sha,parents:git('rev-list','--parents','-n1',sha).split(' ').slice(1).map(sha=>({sha})),commit:{tree:{sha:git('rev-parse',sha+'^{tree}')}}});}
        const treeMatch=rest.match(/^\/git\/trees\/([a-f0-9]{40})$/);
        if(treeMatch)return ok({truncated:false,tree:git('ls-tree',treeMatch[1]).split('\n').map(line=>{const [metadata,file]=line.split('\t');const [,type,sha]=metadata.split(' ');return {path:file,type,sha};})});
        if(rest==='/branches/main')return ok({name:'main',commit:{id:faults.branchHead||repo.head||head}});
        if(rest==='/branches')return ok([{name:'main'},...(faults.newBranch?[{name:'external'}]:[])]);
        if(['/issues','/pulls','/releases'].includes(rest))return ok([]);
        if(rest.startsWith('/branch_protections')){
          if(method==='POST'){protections.set(full,body);return ok(body,201);}return protections.has(full)?ok(protections.get(full)):no();
        }
      }
      if(url==='/admin/users'&&method==='POST'){
        faults.accountPosts++;if(faults.failAccount===faults.accountPosts)return no(503);
        const user={...body,id:++sequence,login:body.username,is_admin:false};users.set(user.login,user);return ok({id:user.id,login:user.login,is_admin:false},201);
      }
      const userMatch=url.match(/^\/(?:admin\/)?users\/([^/]+)(.*)$/);
      if(userMatch){const login=userMatch[1],rest=userMatch[2],u=users.get(login);if(!u)return no();
        if(!rest){if(method==='DELETE'){if(faults.deleteAccount)return no(503);if(u.org)return no(422);users.delete(login);for(const team of teams.values())team.members.delete(login);return ok(null,204);}
          if(method==='PATCH')Object.assign(u,body);
          return ok({id:u.id,login,is_admin:false});}
        if(rest==='/tokens')return method==='POST'?(faults.failTokens?no(503):ok({id:++sequence,sha1:'fixture-token-'+sequence},201)):ok([]);
      }
      if(url==='/orgs/uffici/teams'){
        if(method==='POST'){const team={...body,id:++sequence,repos:new Set<number>(),members:new Set<string>()};teams.set(team.id,team);return ok({...body,id:team.id});}
        return ok(parsed.searchParams.get('page')==='2'?[]:[...teams.values()].map(({repos,members,...t})=>t));
      }
      const teamMatch=url.match(/^\/teams\/(\d+)(.*)$/);
      if(teamMatch){const team=teams.get(Number(teamMatch[1])),rest=teamMatch[2];if(!team)return no();
        if(!rest&&method==='DELETE'){teams.delete(team.id);return ok(null,204);}
        if(rest==='/repos')return ok([...repos.values()].filter(r=>team.repos.has(r.id)));
        if(rest.startsWith('/repos/')){team.repos.add(repos.get(rest.slice(7))?.id);return ok(null,204);}
        if(rest==='/members')return ok([...team.members].map(login=>({login})));
        if(rest.startsWith('/members/')){if(method==='PUT'){team.members.add(rest.slice(9));users.get(rest.slice(9)).org=true;}else team.members.delete(rest.slice(9));return ok(null,204);}
      }
      no();
    }catch{res.writeHead(500).end();}
  });
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const url='http://127.0.0.1:'+(server.address() as any).port;
  const env={AGENT_OFFICE_CODEX_RUNTIME:path.join(root,'runtime'),AGENT_OFFICE_FLOOR_FORGEJO:path.join(data,'forge.json'),
    AGENT_OFFICE_FORGEJO_AGENT_ADMIN:path.join(data,'admin'),AGENT_OFFICE_CONNECTIONS_DIR:path.join(data,'connections')};
  const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
  t.after(async()=>{for(const[k,v]of Object.entries(old))if(v===undefined)delete process.env[k];else process.env[k]=v;
    server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));rmSync(root,{recursive:true,force:true});});
  writeFileSync(env.AGENT_OFFICE_FORGEJO_AGENT_ADMIN,'admin');
  const store=connections(),serverId=store.putServer({provider:'forgejo',url,name:'local'}).id;
  const reader=store.putAccount({serverId,name:'reader',token:'reader'});store.verification(reader.id,'reader');
  writeFileSync(env.AGENT_OFFICE_FLOOR_FORGEJO,JSON.stringify({url,organization:'uffici',token:'writer',readerAccountId:reader.id}));
  const building=new Building(data,projects),floors=new Map(),opened:string[]=[];
  const ctx={cfg:{dataDir:data},building,floors,prompts:{agent:()=>({provider:'codex'})},floorsChanged(){},openFloor(def:any){
    const workers=new AgentRegistry(data,def.id).load();opened.push(def.id);const floor={id:def.id,def,workers:{list:()=>workers},ready:Promise.resolve()};floors.set(def.id,floor);return floor;
  }} as unknown as Ctx;
  const clone=async(_store:any,_account:string,full:string,destination:string)=>{
    await promisify(execFile)('git',['clone','--',seed,destination],{timeout:15000});
    execFileSync('git',['-C',destination,'remote','set-url','origin',url+'/'+full+'.git']);
  };
  return {root,data,projects,ctx,building,store,repos,users,teams,calls,faults,get head(){return head;},clone,opened,env};
}
