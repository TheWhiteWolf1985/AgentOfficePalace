import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { Ctx } from './office/context.js';
import type { OfficeImportOptions, OfficeImportPreview, OfficeImportOperation, PortableOffice } from '../shared/office-package.js';
import { MAX_FLOORS } from '../shared/floors.js';
import { officeRepoName } from '../shared/floor-management.js';
import { cleanWorkerName, workerNameKey } from '../shared/worker-identity.js';
import { agentAppearanceForId } from '../shared/agent-appearance.js';
import { buildingWorkerNames } from './worker-names.js';
import { packageSha256, validateOfficePackage, validatePortableOffice } from './office-package-format.js';
import { packageCheck } from './office-package-zip.js';
import { privateDirectory, atomicConfigurationFile } from './configuration-files.js';
import { connections } from './connections/store.js';
import { cloneRepository } from './connections/git.js';
import { RemoteApi } from './connections/api.js';
import { assignForge, discardImportedAccount, discardImportedTeams, serializeForge } from './forgejo-agents.js';
import { floorForgeConfig, floorForgeRequest, rememberImportedRepository, forgetImportedRepository } from './managed-floors.js';
import { forgeIdentityFile } from './agent-forgejo-bindings.js';
import { openConfiguration, officeImportRows } from './floor-registry.js';
import { readPortableOfficeSnapshot } from './office-package-export.js';
import { importId, readImports, saveImport, unfinishedImport, retireImportTemporaries, type ImportJournal } from './office-import-journal.js';

function check(ok: unknown, message: string): asserts ok { packageCheck(ok, 'IMPORT_INVALID', message); }
const terminal = (j: ImportJournal) => !unfinishedImport(j);
function name(value: unknown, max: number) {
  check(typeof value === 'string' && value.length <= max && !/[\x00-\x1f]/.test(value), 'Nome non valido');
  const clean = cleanWorkerName(value); check(clean.length > 0 && clean.length <= max, 'Nome non valido'); return clean;
}
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-c','core.hooksPath=/dev/null','-C',dir,...args],
  { encoding:'utf8', timeout:15000, stdio:['ignore','pipe','ignore'] }).trim();
function tree(dir: string): string {
  const entries: [string, string][] = [];
  let bytes=0;
  const walk = (base: string, relative = '') => {
    for (const n of readdirSync(base).sort()) {
      if (!relative && n === '.agent-office') continue;
      const file = path.join(base,n), rel = relative ? relative + '/' + n : n, stat = lstatSync(file);
      check(!stat.isSymbolicLink(), 'Workspace modificato o contenente collegamenti');
      if (stat.isDirectory()) walk(file,rel);
      else { bytes+=stat.size;check(stat.isFile() && stat.size<=16*1024*1024 && bytes<=64*1024*1024 && entries.length<4096, 'Workspace inatteso o troppo grande per il recupero'); entries.push([rel,packageSha256(readFileSync(file))]); }
    }
  };
  walk(dir); return packageSha256(Buffer.from(JSON.stringify(entries)));
}
type Journal = ImportJournal & { workspaceTree?: string; seedHashes?: Record<string,string> };
interface TestOptions { clone?: typeof cloneRepository; checkpoint?: (journal: Readonly<Journal>) => Promise<void> }

function seeds(j: Journal): Record<string, Buffer> {
  const workers=j.definition.agents.map((a,i)=>({id:j.workerIds[i],name:a.name,deskId:a.deskId,kind:'agent',provider:'codex',runtime:'docker',
    assignment:{tenure:'permanent',role:a.role},sharedCodexLogin:j.definition.profile?.sharedLogin[a.key]??true,paused:true,
    model:a.engine.model.value??undefined,effort:a.engine.effort.value??undefined,prompt:a.initialInstructions??undefined,
    color:a.color??undefined,appearance:a.appearance??undefined,createdBy:j.floor.addedBy,createdAt:j.floor.addedAt}));
  const labels=Object.fromEntries(Object.entries(j.definition.office.labels).map(([id,label])=>[id,{...label,by:j.floor.addedBy,at:j.floor.addedAt}]));
  return {'workers.json':Buffer.from(JSON.stringify(workers)),'floorplan.json':Buffer.from(JSON.stringify({wing:j.definition.office.wing,labels}))};
}

/** Durable orchestration. Configuration is prepared offline; no agent/container is started by an import. */
export class OfficeImporter {
  private active = new Map<string, { promise: Promise<void>; cancelled: boolean; abort: AbortController }>();
  constructor(private ctx: Ctx, private options: TestOptions = {}) {}
  private jobs() { return readImports(this.ctx.cfg.dataDir) as Journal[]; }
  private save(j: Journal) { saveImport(this.ctx.cfg.dataDir,j); }
  private job(id: unknown) { check(importId(id),'Identificativo importazione non valido'); const j=this.jobs().find(j=>j.id===id);check(j,'Importazione non trovata');return j; }
  private view(j: Journal): OfficeImportOperation {
    return { id:j.id,state:j.state,stage:j.stage,officeName:j.definition.office.name,agents:j.workerIds.length,createdAt:j.createdAt,
      ...(j.state==='completed' && {floorId:j.floor.id,repository:j.floor.repo,workspace:j.floor.dir}),message:j.message,remaining:j.remaining };
  }
  list() { return this.jobs().sort((a,b)=>Number(unfinishedImport(b))-Number(unfinishedImport(a))||b.createdAt-a.createdAt).map(j=>this.view(j)); }
  importedSettings(id:unknown) {
    const j=this.job(id);
    check(j.state==='completed','Importazione non completata');
    return {profile:j.definition.profile??null,agents:j.definition.agents.map((a,i)=>({
      key:a.key,id:j.workerIds[i],name:a.name,initialInstructions:a.initialInstructions
    }))};
  }
  status(id: unknown) { return this.view(this.job(id)); }
  activity() { return new Set([...this.active.keys(),...this.jobs().filter(j=>['queued','running','rolling-back'].includes(j.state)).map(j=>j.id)]).size; }

  preview(bytes: Buffer, id: unknown, input?: Partial<OfficeImportOptions>): OfficeImportPreview {
    check(importId(id),'Identificativo importazione non valido');
    const {office,report} = validateOfficePackage(bytes);
    check(input?.createPrivateRepository===undefined||typeof input.createPrivateRepository==='boolean','Scelta repository non valida');
    const cfg=input?.createPrivateRepository===true?floorForgeConfig():undefined;
    check(!!process.env.AGENT_OFFICE_CODEX_RUNTIME && (!cfg||!!process.env.AGENT_OFFICE_FORGEJO_AGENT_ADMIN),'Configurare il runtime Codex e le identita Forgejo');
    check(this.ctx.building.list().length + this.ctx.building.pending().length < MAX_FLOORS,'Edificio pieno');
    if(input!==undefined) check(input && typeof input==='object' && !Array.isArray(input) && Object.keys(input).every(k=>['officeName','agentNames','createPrivateRepository'].includes(k)),'Opzioni non valide');
    const officeName=name(input?.officeName ?? office.office.name,80);
    if(input?.agentNames) check(typeof input.agentNames==='object' && !Array.isArray(input.agentNames)
      && Object.keys(input.agentNames).every(k=>office.agents.some(a=>a.key===k)),'Nomi agenti non validi');
    const taken = new Set(buildingWorkerNames(this.ctx).map(w=>workerNameKey(w.name)));
    const reserved = new Set(office.agents.map(a=>workerNameKey(a.name)));
    const inherited=this.ctx.prompts.agent();
    const agents=office.agents.map(a=>{
      let next=name(input?.agentNames?.[a.key] ?? a.name,100);
      if(input?.agentNames?.[a.key] !== undefined) check(!taken.has(workerNameKey(next)),'Esiste gia un agente con questo nome: aggiornare l’anteprima');
      else if(taken.has(workerNameKey(next))) {
        const base=next, suffix=' · '+officeName; let count=1;
        do { const end=suffix+(count===1?'':' ('+count+')');next=base.slice(0,Math.max(1,100-end.length))+end;count++; } while(taken.has(workerNameKey(next))||reserved.has(workerNameKey(next)));
      }
      taken.add(workerNameKey(next));
      const resolve=(field:'model'|'effort')=>a.engine[field].value ?? (inherited?.provider==='codex' ? inherited[field] ?? null : null);
      return {key:a.key,originalName:a.name,name:next,role:a.role,deskId:a.deskId,model:resolve('model'),effort:resolve('effort'),
        modelSource:a.engine.model.source,effortSource:a.engine.effort.source};
    });
    const root=path.resolve(this.ctx.building.projectsDir), repo=(officeRepoName(officeName)||'Uff_importato')+'_imp_'+id.slice(0,8);
    const data={packageSha256:packageSha256(bytes),officeName,agents,profile:office.profile,prompts:Object.fromEntries(office.agents.map(a=>[a.key,a.initialInstructions])),warnings:[...report.warnings,
      'Gli agenti saranno creati in pausa. Disponibilita effettiva dei modelli da verificare all’avvio.'],repository:cfg?cfg.organization+'/'+repo:'',
      workspace:path.join(root,'office-import-'+id,'workspace')};
    return {...data,confirmation:packageSha256(Buffer.from(JSON.stringify(data)))};
  }

  start(bytes: Buffer, id: unknown, input: OfficeImportOptions, confirmation: unknown, who: string): OfficeImportOperation {
    check(importId(id),'Identificativo importazione non valido');
    check(input && typeof input==='object' && typeof input.officeName==='string' && input.agentNames && typeof input.agentNames==='object','Opzioni importazione richieste');
    const requestHash=packageSha256(Buffer.from(JSON.stringify([packageSha256(bytes),input])));
    const prior=this.jobs().find(j=>j.id===id);
    if(prior) {check(prior.requestHash===requestHash,'Identificativo gia usato per un altro pacchetto');return this.view(prior);}
    check(!officeImportDraining(this.ctx),'Aggiornamento in corso: attendere prima di importare un ufficio');
    check(this.jobs().length<200,'Registro importazioni pieno: conservare e archiviare lo storico prima di continuare');
    const preview=this.preview(bytes,id,input); check(preview.confirmation===confirmation,'Anteprima cambiata: verificarla nuovamente');
    const payload=structuredClone(validateOfficePackage(bytes).office), cfg=preview.repository?floorForgeConfig():undefined;
    payload.office.name=preview.officeName;
    payload.agents.forEach((a,i)=>{
      const selected=preview.agents[i];a.name=selected.name;
      if(!payload.profile)a.key='agent-'+(i+1);
      for(const field of ['model','effort'] as const) a.engine[field]=selected[field]===null?{value:null,source:'destination-default'}:{value:selected[field],source:'explicit'};
    });
    validatePortableOffice(payload);
    const ids=payload.agents.map(()=>randomBytes(6).toString('hex'));
    payload.agents.forEach((a,i)=>{a.appearance??=agentAppearanceForId(ids[i]);});
    check(new Set(ids).size===ids.length && ids.every(id=>!existsSync(forgeIdentityFile(id)) && !existsSync(path.join(process.env.AGENT_OFFICE_CODEX_RUNTIME!,'workers',id))
      && !buildingWorkerNames(this.ctx).some(w=>w.id===id)), 'Identificativo agente gia utilizzato');
    const j: Journal={schema:1,id,requestHash,packageSha256:preview.packageSha256,state:'queued',stage:'queued',createdAt:Date.now(),definition:payload,
      floor:{id:'import-'+id.replaceAll('-','').slice(0,24),name:preview.officeName,dir:preview.workspace,...(preview.repository?{repo:preview.repository}:{}),
        palette:payload.office.palette,addedBy:who.slice(0,100),addedAt:Date.now()}, workerIds:ids,
      projectsRoot:path.resolve(this.ctx.building.projectsDir),runtimeRoot:path.resolve(process.env.AGENT_OFFICE_CODEX_RUNTIME!),issuer:cfg?.url??'',organization:cfg?.organization??'',
      wrapper:path.dirname(preview.workspace),repoDescription:'Agent Office Palace import '+id,remaining:[]};
    this.save(j); this.schedule(j,()=>this.perform(j)); return this.view(j);
  }
  private schedule(j: Journal, run: () => Promise<void>) {
    const active={cancelled:false,promise:Promise.resolve(),abort:new AbortController()};this.active.set(j.id,active);
    active.promise=serializeForge(run).catch(()=>{console.error('agent-office: recupero importazione da verificare',j.id);}).finally(()=>this.active.delete(j.id));
  }
  private scheduleRollback(j: Journal) {
    check(!officeImportDraining(this.ctx),'Aggiornamento in corso: attendere prima di riprovare il recupero');
    j.state='rolling-back';this.save(j);this.schedule(j,()=>this.rollback(this.job(j.id)));
  }
  async wait(id: string) { await this.active.get(id)?.promise; return this.status(id); }
  cancel(id: unknown) {
    const j=this.job(id), active=this.active.get(j.id);
    if(active) {active.cancelled=true;active.abort.abort();}
    else if(unfinishedImport(j)) this.scheduleRollback(j);
    return this.status(j.id);
  }
  retry(id: unknown) {
    const j=this.job(id);
    if(!this.active.has(j.id) && unfinishedImport(j)) this.scheduleRollback(j);
    return this.status(j.id);
  }
  /** Pending floors stay quarantined by openFloors; network recovery must not block HTTP startup. */
  async recover() {
    retireImportTemporaries(this.ctx.cfg.dataDir);
    const jobs=this.jobs().filter(unfinishedImport);
    for(const j of jobs) if(!this.active.has(j.id)) this.scheduleRollback(j);
    await Promise.all(jobs.map(j=>this.wait(j.id)));
  }
  private async checkpoint(j: Journal, stage: string) {
    j.stage=stage;this.save(j);await this.options.checkpoint?.(j);
    if(this.active.get(j.id)?.cancelled) throw Error('Importazione annullata');
  }
  private environment(j: Journal) {
    validatePortableOffice(j.definition);
    const cfg=j.floor.repo?floorForgeConfig():undefined;
    check((cfg?.url??'')===j.issuer && (cfg?.organization??'')===j.organization && path.resolve(process.env.AGENT_OFFICE_CODEX_RUNTIME??'')===j.runtimeRoot,'Configurazione destinazione cambiata: verificare il recupero');
    check(j.workerIds.length===j.definition.agents.length && new Set(j.workerIds).size===j.workerIds.length,'Registro agenti non valido');
    check(j.wrapper===path.join(j.projectsRoot,'office-import-'+j.id) && j.floor.dir===path.join(j.wrapper,'workspace')
      && j.floor.id==='import-'+j.id.replaceAll('-','').slice(0,24) && (cfg?j.floor.repo?.startsWith(cfg.organization+'/'):!j.floor.repo&&!j.floor.forgejoId) && j.repoDescription==='Agent Office Palace import '+j.id,'Risorse importazione non valide');
    check(!existsSync(j.projectsRoot) || realpathSync(j.projectsRoot)===j.projectsRoot,'Radice workspace sostituita');
    return cfg;
  }
  private async perform(j: Journal) {
    j.state='running';
    try {
      mkdirSync(j.projectsRoot,{recursive:true}); const cfg=this.environment(j);
      const names=new Set(buildingWorkerNames(this.ctx).map(w=>workerNameKey(w.name)));
      check(j.definition.agents.every(a=>!names.has(workerNameKey(a.name))),'Nomi occupati dopo l’anteprima: ripetere l’importazione');
      check(!existsSync(j.wrapper) && (!cfg||!await floorForgeRequest(cfg,'/repos/'+j.floor.repo)),'Destinazione gia esistente');
      await this.checkpoint(j,'planned');
      mkdirSync(j.wrapper,{mode:0o700});
      atomicConfigurationFile(path.join(j.wrapper,'.office-import-owner.json'),Buffer.from(JSON.stringify({id:j.id})));
      await this.checkpoint(j,'workspace-created');
      if(cfg) {
        const repo=await floorForgeRequest(cfg,'/orgs/'+cfg.organization+'/repos','POST',
          {name:j.floor.repo!.split('/')[1],description:j.repoDescription,private:true,auto_init:false,default_branch:'main'});
        check(repo?.private && repo.full_name===j.floor.repo && Number.isSafeInteger(repo.id),'Repository creato non valido');
        j.floor.forgejoId=repo.id;this.save(j);
        const readme=Buffer.from('# '+j.definition.office.name+'\n\n'+j.repoDescription+'\n');
        const created=await floorForgeRequest(cfg,'/repos/'+j.floor.repo+'/contents/README.md','POST',
          {branch:'main',message:j.repoDescription,content:readme.toString('base64')});
        const head=created?.commit?.sha;
        check(typeof head==='string' && /^[a-f0-9]{40}$/.test(head),'Commit iniziale non disponibile');
        const commit=await floorForgeRequest(cfg,'/repos/'+j.floor.repo+'/git/commits/'+head);
        const treeSha=commit.commit?.tree?.sha;
        check(commit.sha===head && commit.parents?.length===0 && typeof treeSha==='string','Repository modificato prima della inizializzazione');
        const initialTree=await floorForgeRequest(cfg,'/repos/'+j.floor.repo+'/git/trees/'+treeSha+'?recursive=1');
        const blob=createHash('sha1').update(Buffer.from('blob '+readme.length+'\0')).update(readme).digest('hex');
        check(!initialTree.truncated && initialTree.tree?.length===1 && initialTree.tree[0].path==='README.md'
          && initialTree.tree[0].type==='blob' && initialTree.tree[0].sha===blob,'Contenuti esterni presenti prima della inizializzazione');
        j.repoHead=head;await this.checkpoint(j,'repository-created');await this.checkpoint(j,'cloning');
        await (this.options.clone??cloneRepository)(connections(),cfg.readerAccountId,j.floor.repo!,j.floor.dir,this.active.get(j.id)?.abort.signal);
        check(git(j.floor.dir,'rev-parse','HEAD')===j.repoHead,'Repository cambiato durante il clone');
        check(!existsSync(path.join(j.floor.dir,'.agent-office')),'Il checkout contiene una cartella riservata');
        j.workspaceTree=tree(j.floor.dir);j.workspaceReady=true;await this.checkpoint(j,'cloned');
        for(let i=0;i<j.workerIds.length;i++) {
          const a=j.definition.agents[i];
          const access=await assignForge(j.workerIds[i],j.floor,{tenure:'permanent',role:a.role},undefined,{importCleanup:true});
          check(access.status==='ready' && !access.error,'Configurazione identita Forgejo non riuscita');
          await this.checkpoint(j,'agent-'+(i+1));
        }
      } else {
        mkdirSync(j.floor.dir,{mode:0o700});
        j.workspaceTree=tree(j.floor.dir);j.workspaceReady=true;await this.checkpoint(j,'local-workspace');
      }
      const local=path.join(j.floor.dir,'.agent-office'); privateDirectory(local);
      const contents=seeds(j);
      j.seedHashes=Object.fromEntries(Object.entries(contents).map(([key,bytes])=>[key,packageSha256(bytes)]));this.save(j);
      for(const [key,bytes] of Object.entries(contents)) atomicConfigurationFile(path.join(local,key),bytes,j.id);
      await this.checkpoint(j,'prepared');
      check(j.definition.agents.every(a=>!new Set(buildingWorkerNames(this.ctx).map(w=>workerNameKey(w.name))).has(workerNameKey(a.name))),'Nomi occupati dopo l’anteprima');
      this.ctx.building.attachImport(j.floor);
      if(cfg) connections().bind({dir:j.floor.dir,floorId:j.floor.id,accountId:cfg.readerAccountId,repository:j.floor.repo!,agents:{}});
      if(cfg) rememberImportedRepository(this.ctx,cfg,{id:j.floor.forgejoId!,full_name:j.floor.repo!,private:true});
      await this.checkpoint(j,'registered');
      j.state='completed';j.stage='completed';j.message='Ufficio importato. Agenti in pausa.';this.save(j);
      const floor=this.ctx.openFloor(j.floor);
      if(floor) await floor.ready;
      else {j.message='Ufficio importato in pausa; apertura del piano da verificare al riavvio.';this.save(j);}
      this.ctx.floorsChanged();
    } catch { if(j.state!=='completed') {j.message=this.active.get(j.id)?.cancelled?'Importazione annullata':'Importazione interrotta o non riuscita';await this.rollback(j);} }
  }

  private async rollback(j: Journal) {
    if(terminal(j)) return;
    if(j.stage==='queued') {j.state='rolled-back';j.message='Importazione non avviata. Nessuna risorsa creata.';this.save(j);return;}
    j.state='rolling-back';j.remaining=[];this.save(j);
    try {
      const cfg=this.environment(j);
      const def=this.ctx.building.list().find(d=>d.id===j.floor.id);
      let expectedRows:string|undefined;
      if(def) {
        check(isDeepStrictEqual(def,j.floor),'Piano modificato esternamente');
        const db=openConfiguration(this.ctx.cfg.dataDir);
        try {
          db.transaction(()=>{
          const actual=readPortableOfficeSnapshot(db,def.id,{provider:'codex'});
          if(j.definition.profile){actual.formatVersion=2;actual.profile=j.definition.profile;actual.agents.forEach((a,i)=>a.key=j.definition.agents[i].key);}
          check(isDeepStrictEqual(actual,j.definition),'Configurazione del piano modificata esternamente');
          const ids=(db.prepare('SELECT id FROM agents WHERE office_id=? ORDER BY position').all(def.id) as {id:string}[]).map(r=>r.id);
          check(isDeepStrictEqual(ids,j.workerIds),'Organico modificato esternamente');
          check((db.prepare("SELECT count(*) n FROM agent_containers WHERE agent_id IN (SELECT id FROM agents WHERE office_id=?) AND runtime='docker' AND template_ref='codex' AND paused=1").get(def.id) as {n:number}).n===ids.length,'Profili agenti modificati esternamente');
          const login=db.prepare('SELECT shared_login FROM agent_containers WHERE agent_id=?');
          check(j.definition.agents.every((a,i)=>(login.get(ids[i]) as {shared_login:number}).shared_login===Number(j.definition.profile?.sharedLogin[a.key]??true)),'Accesso condiviso modificato');
          expectedRows=officeImportRows(db,def.id);
          }).deferred();
        } finally {db.close();}
      }
      check(!this.ctx.floors.has(j.floor.id),'Piano gia aperto: recupero manuale richiesto');
      let repo=cfg?await floorForgeRequest(cfg,'/repos/'+j.floor.repo):undefined;
      if(cfg&&repo) {
        check(repo.private && repo.full_name===j.floor.repo && repo.description===j.repoDescription
          && (!j.floor.forgejoId || repo.id===j.floor.forgejoId),'Repository modificato esternamente');
        j.floor.forgejoId=repo.id;this.save(j);
        // Without the initial HEAD there is no evidence that the remote is still untouched.
        check(j.repoHead,'Commit iniziale non registrato: conservare il repository per verifica');
        {
          const branch=await floorForgeRequest(cfg,'/repos/'+j.floor.repo+'/branches/main');
          check(branch?.commit?.id===j.repoHead,'Repository aggiornato esternamente');
          const branches=await floorForgeRequest(cfg,'/repos/'+j.floor.repo+'/branches?limit=2');
          check(branches.length===1 && branches[0].name==='main','Branch aggiunti esternamente');
        }
        const reader=new RemoteApi(connections(),cfg.readerAccountId);
        for(const endpoint of ['/issues?state=all&limit=1','/pulls?state=all&limit=1','/releases?limit=1'])
          check((await reader.request('/repos/'+j.floor.repo+endpoint)).length===0,'Contenuti aggiunti esternamente');
      }
      if(existsSync(j.wrapper)) {
        check(realpathSync(j.wrapper)===j.wrapper && lstatSync(j.wrapper).isDirectory(),'Workspace sostituito');
        const marker=path.join(j.wrapper,'.office-import-owner.json');
        if(!existsSync(marker)) {
          check(readdirSync(j.wrapper).every(n=>{
            const prefix='.office-import-owner.json.',part=n.slice(prefix.length,-4),file=path.join(j.wrapper,n);
            return n.startsWith(prefix)&&n.endsWith('.tmp')&&importId(part)&&lstatSync(file).isFile()&&!lstatSync(file).isSymbolicLink();
          }),'Proprieta workspace non verificata');
        }
        else check(!lstatSync(marker).isSymbolicLink() && readFileSync(marker,'utf8')===JSON.stringify({id:j.id})
          && readdirSync(j.wrapper).every(n=>['.office-import-owner.json','workspace'].includes(n)),'Workspace modificato esternamente');
        if(existsSync(j.floor.dir) && j.workspaceTree) check(tree(j.floor.dir)===j.workspaceTree,'File workspace modificati esternamente');
        else if(existsSync(j.floor.dir)) {
          check(readdirSync(j.floor.dir).every(n=>n==='.git'),'Clone parziale conservato: verificare il workspace prima del recupero');
          tree(j.floor.dir);
        }
        const local=path.join(j.floor.dir,'.agent-office');
        if(existsSync(local)) for(const n of readdirSync(local)) {
          const file=path.join(local,n),stat=lstatSync(file),expected=seeds(j);
          const key=Object.keys(expected).find(key=>n===key||n.startsWith(key+'.')&&n.endsWith('.tmp')&&importId(n.slice(key.length+1,-4)));
          check(key && !stat.isSymbolicLink() && stat.isFile() && stat.size<=expected[key].length,'Configurazione locale modificata esternamente');
          const bytes=readFileSync(file);
          if(j.seedHashes?.[n]) check(packageSha256(bytes)===j.seedHashes[n],'Configurazione locale modificata esternamente');
          else {
            check(j.seedHashes?.[key]===packageSha256(expected[key]),'Temporaneo configurazione non riconosciuto');
            // New writes use the journal ID and may be partial. Older random-ID temporaries
            // qualify only when their complete contents match the journal's expected seed.
            check(n===key+'.'+j.id+'.tmp' ? bytes.length<=expected[key].length && expected[key].subarray(0,bytes.length).equals(bytes)
              : packageSha256(bytes)===j.seedHashes[key],'Temporaneo configurazione modificato esternamente');
          }
        }
      }
      if(cfg)for(const id of j.workerIds) await discardImportedAccount(id,j.floor,def?this.ctx.cfg.dataDir:undefined);
      if(repo) await discardImportedTeams(j.floor.repo!,repo.id);
      if(cfg&&repo) await floorForgeRequest(cfg,'/repos/'+j.floor.repo,'DELETE');
      if(def) this.ctx.building.discardImport(def,expectedRows!);
      if(cfg)connections().unbind(j.floor.dir);
      if(cfg&&j.floor.forgejoId) forgetImportedRepository(this.ctx,cfg,{id:j.floor.forgejoId,full_name:j.floor.repo!,private:true});
      if(cfg)for(const id of j.workerIds) {
        const file=forgeIdentityFile(id);
        if(existsSync(path.dirname(file)))for(const n of readdirSync(path.dirname(file))) {
          const prefix=id+'.json.';
          if(n===id+'.json' || n.startsWith(prefix)&&n.endsWith('.tmp')&&importId(n.slice(prefix.length,-4))) {
            const owned=path.join(path.dirname(file),n);check(!lstatSync(owned).isSymbolicLink()&&lstatSync(owned).isFile(),'Credenziale sostituita');unlinkSync(owned);
          }
        }
      }
      if(existsSync(j.wrapper)) rmSync(j.wrapper,{recursive:true,force:false});
      this.cleanupBackups(j);
      j.state='rolled-back';j.stage='rolled-back';j.message=(j.message??'Importazione interrotta')+'. Risorse create rimosse.';
      this.save(j);this.ctx.floorsChanged();
    } catch {
      j.state='cleanup-required';j.message='Recupero incompleto. Risorse conservate per verifica; riprovare il recupero quando i servizi sono disponibili.';
      j.remaining=['Repository: '+j.floor.repo,'Workspace: '+j.wrapper,'Piano: '+j.floor.id,'Identita agenti: '+j.workerIds.join(', ')];this.save(j);
    }
  }
  private cleanupBackups(j: Journal) {
    const base=path.join(this.ctx.cfg.dataDir,'configuration-backups');
    const targets=[path.join(base,'agents',j.floor.id),path.join(base,'office-desks',j.floor.id)];
    const forge=path.join(base,'forgejo-bindings');
    if(existsSync(forge)) for(const n of readdirSync(forge)) if(j.workerIds.some(id=>n.startsWith(id+'-'))) targets.push(path.join(forge,n));
    for(const dir of targets) if(existsSync(dir)) {check(realpathSync(dir)===dir && dir.startsWith(base+path.sep),'Backup importazione sostituito');rmSync(dir,{recursive:true,force:false});}
  }
}
const importers=new WeakMap<Ctx,OfficeImporter>();
const drains=new WeakMap<Ctx,number>();
/** Short renewable lease: a failed updater cannot indefinitely lock office imports. */
export function drainOfficeImports(ctx: Ctx, hold: boolean) { if(hold)drains.set(ctx,Date.now()+30000);else drains.delete(ctx); }
export function officeImportDraining(ctx: Ctx) { return (drains.get(ctx)??0)>Date.now(); }
export function officeImporter(ctx: Ctx) { let found=importers.get(ctx);if(!found){found=new OfficeImporter(ctx);importers.set(ctx,found);}return found; }
export function officeImportActivity(ctx: Ctx) { return importers.get(ctx)?.activity()??0; }
