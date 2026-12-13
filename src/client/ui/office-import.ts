import type { OfficeImportOptions, OfficeImportPreview, OfficeImportOperation } from '../../shared/office-package';
import { OFFICE_PACKAGE_MAX_BYTES } from '../../shared/office-package';
import { t } from '../../shared/i18n';
import { h } from './dom';
import { connectionButton as button, connectionField as field } from './connections-client';

export function officeImportControls(file: HTMLInputElement, saved: () => boolean, imported?: (id: string) => void) {
  const controller=new AbortController(), message=h('p.connection-status',{role:'status','aria-live':'polite'});
  const createRepo=h('input',{type:'checkbox'}) as HTMLInputElement;
  const previewArea=h('div'), jobs=h('div');let preview:OfficeImportPreview|undefined,id=crypto.randomUUID(),lastFile:File|undefined;
  let encoded='',dirty=false,busy=false,timer:ReturnType<typeof setTimeout>|undefined,notified='';
  let revision=0,refreshing=false,failures=0,pollError='',watched:string|undefined;
  let officeName:HTMLInputElement|undefined,names:Record<string,HTMLInputElement>={};
  async function request(action:string,body:object) {
    const r=await fetch('/api/office-packages/'+action,{method:'POST',credentials:'same-origin',cache:'no-store',signal:controller.signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await r.json();if(!r.ok)throw Error(result.error??t('Connection failed'));return result;
  }
  async function run(work:()=>Promise<void>) {
    if(busy)return;busy=true;check.disabled=true;apply.disabled=true;
    try {await work();}catch(e){if(!controller.signal.aborted)message.textContent=(e as Error).message;}
    finally{busy=false;check.disabled=controller.signal.aborted;apply.disabled=controller.signal.aborted||!preview||dirty||file.files?.[0]!==lastFile;}
  }
  function options():OfficeImportOptions|undefined {
    return officeName?{...(createRepo.checked?{createPrivateRepository:true}:{}),officeName:officeName.value,agentNames:Object.fromEntries(Object.entries(names).map(([key,input])=>[key,input.value]))}:undefined;
  }
  const changed=()=>{revision++;dirty=true;apply.disabled=true;message.textContent=t('Refresh the import preview after editing.');};
  createRepo.onchange=changed;
  const check=button(t('Preview office import'),()=>run(async()=>{
    if(!saved())throw Error(t('Apply the office changes before importing.'));
    const selected=file.files?.[0];if(!selected)throw Error(t('Choose an office ZIP package'));
    const requestedRevision=revision,requestedOptions=lastFile===selected?options():undefined;
    if(selected.size>OFFICE_PACKAGE_MAX_BYTES)throw Error(t('Package exceeds 4 MiB'));
    if(lastFile!==selected){createRepo.checked=false;lastFile=selected;id=crypto.randomUUID();preview=undefined;officeName=undefined;names={};
      const bytes=new Uint8Array(await selected.arrayBuffer());let binary='';
      for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));encoded=btoa(binary);
    }
    if(controller.signal.aborted||revision!==requestedRevision||file.files?.[0]!==selected)return;
    const result=await request('preview',{id,packageBase64:encoded,options:requestedOptions}) as OfficeImportPreview;
    if(controller.signal.aborted||revision!==requestedRevision||file.files?.[0]!==selected)return;
    preview=result;
    officeName=h('input',{maxlength:'80',value:preview.officeName}) as HTMLInputElement;officeName.oninput=changed;
    names={};const rows=preview.agents.map(a=>{
      const input=h('input',{maxlength:'100',value:a.name,'aria-label':t('Imported agent name')+' · '+a.originalName}) as HTMLInputElement;
      input.oninput=changed;names[a.key]=input;
      const source=(value:string)=>t(value==='explicit'?'Configured on source':value==='office-default'?'Source default':'Inherited from destination');
      const value=(field:'model'|'effort')=>h('td',{},a[field]??t('CLI default'),h('p.setting-note',{},source(a[field+'Source' as 'modelSource'|'effortSource'])));
      return h('tr',{},h('td',{},a.originalName),h('td',{},input),h('td',{},t(a.role==='chief'?'Office chief':a.role==='supervisor'?'Lead operator':'Operator')),value('model'),value('effort'));
    });
    previewArea.replaceChildren(field(t('Imported office name'),officeName),h('label',{},createRepo,' Crea e collega un nuovo repository privato locale'),
      h('p.setting-note',{},preview.repository||'Nessun repository collegato. Sceglilo dopo in Gestione piani.'),
      h('details',{},h('summary',{},'Istruzioni e policy da verificare'),
        h('p.setting-note',{},'Profilo proposto. Permessi, destinazione di pubblicazione e accessi restano locali.'),
        h('pre',{style:'white-space:pre-wrap;overflow-wrap:anywhere'},JSON.stringify(preview.profile??{},null,2)),
        ...preview.agents.map(a=>h('details',{},h('summary',{},a.name),h('pre',{style:'white-space:pre-wrap;overflow-wrap:anywhere'},preview?.prompts?.[a.key]??'—')))),
      h('p.setting-note',{},preview.workspace),h('div',{style:'overflow-x:auto'},h('table',{},h('thead',{},h('tr',{},
        ...[t('Original name'),t('Imported agent name'),t('Role'),t('Model'),t('Reasoning')].map(text=>h('th',{},text)))),h('tbody',{},...rows))),
      h('details',{},h('summary',{},t('Defaults and compatibility notes')+' · '+preview.warnings.length),...preview.warnings.map(text=>h('p.setting-note',{},text))),
      h('p.setting-note',{},'Gli agenti restano in pausa. Nessun documento, sessione o credenziale viene trasferito.'));
    dirty=false;message.textContent=t('Review the preview, then confirm the import.');
  }));
  const apply=button(t('Import office in pause'),()=>run(async()=>{
    if(!preview||dirty||file.files?.[0]!==lastFile)throw Error(t('Refresh the import preview after editing.'));
    if(!saved())throw Error(t('Apply the office changes before importing.'));
    const requestedRevision=revision;
    const operation=await request('import',{id,packageBase64:encoded,options:options(),confirmation:preview.confirmation}) as OfficeImportOperation;
    message.textContent=t('Import accepted. You can close this window; its progress is saved.');
    id=crypto.randomUUID();
    if(revision===requestedRevision){preview=undefined;officeName=undefined;names={};dirty=false;previewArea.replaceChildren();}
    else dirty=true;
    await refresh(operation.id);
  }),'primary');apply.disabled=true;
  file.addEventListener('change',()=>{
    revision++;lastFile=undefined;encoded='';preview=undefined;officeName=undefined;names={};previewArea.replaceChildren();dirty=true;apply.disabled=true;
    message.textContent=t('Preview the selected package before importing.');
  },{signal:controller.signal});

  async function refresh(watching?:string) {
    if(controller.signal.aborted)return;
    if(watching)watched=watching;
    if(refreshing)return;
    refreshing=true;clearTimeout(timer);let again=false;
    try {
    const list=await request('operations',{}) as OfficeImportOperation[];
    if(controller.signal.aborted)return;
    if(pollError&&message.textContent===pollError)message.textContent='';
    pollError='';
    failures=0;
    jobs.replaceChildren(...list.map(job=>{
      const stages:Record<string,string>={queued:t('Waiting'),planned:t('Checking destination'),'workspace-created':t('Workspace created'),
        'repository-created':t('Private repository created'),cloning:t('Preparing workspace'),cloned:t('Workspace ready'),prepared:t('Configuration ready'),registered:t('Office registered')};
      const stage=job.stage.startsWith('agent-')?t('Agent identities configured')+' · '+job.stage.slice(6):stages[job.stage];
      const row=h('div.connection-card',{},h('strong',{},job.officeName),h('p',{},t(job.state)+(stage?' · '+stage:'')),
        h('p.setting-note',{},job.message??''),...job.remaining.map(text=>h('p.setting-note',{},text)));
      if(job.state==='completed'){
        const details=h('details',{},h('summary',{},'Configurazione di origine e istruzioni importate'));
        const data=h('pre',{style:'white-space:pre-wrap;overflow-wrap:anywhere;max-height:24rem;overflow:auto'});
        details.append(h('p.setting-note',{},'Fotografia dell’importazione. Policy, modelli di testo globali e destinazioni richiedono verifica locale.'),data);
        details.ontoggle=async()=>{
          if(!details.open||data.textContent)return;
          try{data.textContent=JSON.stringify(await request('operations',{id:job.id,settings:true}),null,2);}
          catch(e){message.textContent=(e as Error).message;}
        };
        row.append(details);
      }
      if(['queued','running'].includes(job.state)) row.append(button(t('Cancel import'),async()=>{
        try{await request('cancel',{id:job.id});await refresh(job.id);}catch(e){message.textContent=(e as Error).message;}
      }));
      if(job.state==='cleanup-required')row.append(button(t('Retry import cleanup'),async()=>{
        try{await request('recover',{id:job.id});await refresh(job.id);}catch(e){message.textContent=(e as Error).message;}
      }));
      if(job.id===watched && ['completed','rolled-back','cleanup-required'].includes(job.state)) {
        watched=undefined;
        if(job.state==='completed' && job.floorId && notified!==job.id){notified=job.id;setTimeout(()=>{if(!controller.signal.aborted)imported?.(job.floorId!);},0);}
      }
      return row;
    }));
    again=!!watched||list.some(j=>['queued','running','rolling-back'].includes(j.state));
    }catch(e){if(!controller.signal.aborted){failures++;again=true;pollError=(e as Error).message;message.textContent=pollError;}}
    finally {
      refreshing=false;
      if(again&&!controller.signal.aborted)timer=setTimeout(()=>void refresh(),Math.min(700*2**Math.min(failures,4),10000));
    }
  }
  const element=h('div',{},check,previewArea,apply,message,jobs);
  void refresh();
  return {element,hasDraft:()=>dirty||!!preview||busy,dispose:()=>{controller.abort();clearTimeout(timer);}};
}
