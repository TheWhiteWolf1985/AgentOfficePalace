import type { OfficeImportOptions, OfficeImportPreview, OfficeImportOperation } from '../../shared/office-package';
import { OFFICE_PACKAGE_MAX_BYTES } from '../../shared/office-package';
import { t } from '../../shared/i18n';
import { h } from './dom';
import { connectionButton as button, connectionField as field } from './connections-client';

export function officeImportControls(file: HTMLInputElement, saved: () => boolean, imported?: (id: string) => void) {
  const controller=new AbortController(), message=h('p.connection-status',{role:'status','aria-live':'polite'});
  const previewArea=h('div'), jobs=h('div');let preview:OfficeImportPreview|undefined,id=crypto.randomUUID(),lastFile:File|undefined;
  let encoded='',dirty=false,busy=false,timer:ReturnType<typeof setTimeout>|undefined,notified='';
  let officeName:HTMLInputElement|undefined,names:Record<string,HTMLInputElement>={};
  async function request(action:string,body:object) {
    const r=await fetch('/api/office-packages/'+action,{method:'POST',credentials:'same-origin',cache:'no-store',signal:controller.signal,
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await r.json();if(!r.ok)throw Error(result.error??t('Connection failed'));return result;
  }
  async function run(work:()=>Promise<void>) {
    if(busy)return;busy=true;check.disabled=true;apply.disabled=true;
    try {await work();}catch(e){if(!controller.signal.aborted)message.textContent=(e as Error).message;}
    finally{busy=false;check.disabled=false;apply.disabled=!preview||dirty;}
  }
  function options():OfficeImportOptions|undefined {
    return officeName?{officeName:officeName.value,agentNames:Object.fromEntries(Object.entries(names).map(([key,input])=>[key,input.value]))}:undefined;
  }
  const changed=()=>{dirty=true;apply.disabled=true;message.textContent=t('Refresh the import preview after editing.');};
  const check=button(t('Preview office import'),()=>run(async()=>{
    if(!saved())throw Error(t('Apply the office changes before importing.'));
    const selected=file.files?.[0];if(!selected)throw Error(t('Choose an office ZIP package'));
    if(selected.size>OFFICE_PACKAGE_MAX_BYTES)throw Error(t('Package exceeds 4 MiB'));
    if(lastFile!==selected){lastFile=selected;id=crypto.randomUUID();preview=undefined;officeName=undefined;names={};
      const bytes=new Uint8Array(await selected.arrayBuffer());let binary='';
      for(let i=0;i<bytes.length;i+=32768)binary+=String.fromCharCode(...bytes.subarray(i,i+32768));encoded=btoa(binary);
    }
    preview=await request('preview',{id,packageBase64:encoded,options:options()}) as OfficeImportPreview;
    officeName=h('input',{maxlength:'80',value:preview.officeName}) as HTMLInputElement;officeName.oninput=changed;
    names={};const rows=preview.agents.map(a=>{
      const input=h('input',{maxlength:'100',value:a.name,'aria-label':t('Imported agent name')+' · '+a.originalName}) as HTMLInputElement;
      input.oninput=changed;names[a.key]=input;
      const source=(value:string)=>t(value==='explicit'?'Configured on source':value==='office-default'?'Source default':'Inherited from destination');
      const value=(field:'model'|'effort')=>h('td',{},a[field]??t('CLI default'),h('p.setting-note',{},source(a[field+'Source' as 'modelSource'|'effortSource'])));
      return h('tr',{},h('td',{},a.originalName),h('td',{},input),h('td',{},t(a.role==='chief'?'Office chief':a.role==='supervisor'?'Lead operator':'Operator')),value('model'),value('effort'));
    });
    previewArea.replaceChildren(field(t('Imported office name'),officeName),h('p.setting-note',{},preview.repository),
      h('p.setting-note',{},preview.workspace),h('div',{style:'overflow-x:auto'},h('table',{},h('thead',{},h('tr',{},
        ...[t('Original name'),t('Imported agent name'),t('Role'),t('Model'),t('Reasoning')].map(text=>h('th',{},text)))),h('tbody',{},...rows))),
      h('details',{},h('summary',{},t('Defaults and compatibility notes')+' · '+preview.warnings.length),...preview.warnings.map(text=>h('p.setting-note',{},text))),
      h('p.setting-note',{},t('A new private repository is created. All agents remain paused; no documents, sessions or credentials are transferred.')));
    dirty=false;message.textContent=t('Review the preview, then confirm the import.');
  }));
  const apply=button(t('Import office in pause'),()=>run(async()=>{
    if(!preview||dirty||file.files?.[0]!==lastFile)throw Error(t('Refresh the import preview after editing.'));
    if(!saved())throw Error(t('Apply the office changes before importing.'));
    const operation=await request('import',{id,packageBase64:encoded,options:options(),confirmation:preview.confirmation}) as OfficeImportOperation;
    message.textContent=t('Import accepted. You can close this window; its progress is saved.');
    preview=undefined;previewArea.replaceChildren();await refresh(operation.id);
  }),'primary');apply.disabled=true;
  file.addEventListener('change',()=>{
    preview=undefined;officeName=undefined;names={};previewArea.replaceChildren();dirty=true;apply.disabled=true;
    message.textContent=t('Preview the selected package before importing.');
  },{signal:controller.signal});

  async function refresh(watching?:string) {
    if(controller.signal.aborted)return;
    const list=await request('operations',{}) as OfficeImportOperation[];
    jobs.replaceChildren(...list.map(job=>{
      const stages:Record<string,string>={queued:t('Waiting'),planned:t('Checking destination'),'workspace-created':t('Workspace created'),
        'repository-created':t('Private repository created'),cloning:t('Preparing workspace'),cloned:t('Workspace ready'),prepared:t('Configuration ready'),registered:t('Office registered')};
      const stage=job.stage.startsWith('agent-')?t('Agent identities configured')+' · '+job.stage.slice(6):stages[job.stage];
      const row=h('div.connection-card',{},h('strong',{},job.officeName),h('p',{},t(job.state)+(stage?' · '+stage:'')),
        h('p.setting-note',{},job.message??''),...job.remaining.map(text=>h('p.setting-note',{},text)));
      if(['queued','running'].includes(job.state)) row.append(button(t('Cancel import'),async()=>{
        try{await request('cancel',{id:job.id});await refresh(job.id);}catch(e){message.textContent=(e as Error).message;}
      }));
      if(job.state==='cleanup-required')row.append(button(t('Retry import cleanup'),async()=>{
        try{await request('recover',{id:job.id});await refresh(job.id);}catch(e){message.textContent=(e as Error).message;}
      }));
      if(job.id===watching && ['completed','rolled-back'].includes(job.state)) {
        id=crypto.randomUUID();
        if(job.state==='completed' && job.floorId && notified!==job.id){notified=job.id;setTimeout(()=>{if(!controller.signal.aborted)imported?.(job.floorId!);},0);}
      }
      return row;
    }));
    clearTimeout(timer);
    if(list.some(j=>['queued','running','rolling-back'].includes(j.state)))timer=setTimeout(()=>void refresh(watching).catch(e=>{if(!controller.signal.aborted)message.textContent=(e as Error).message;}),700);
  }
  const element=h('div',{},h('h4',{},t('Import office')),check,previewArea,apply,message,jobs);
  void refresh().catch(e=>{if(!controller.signal.aborted)message.textContent=(e as Error).message;});
  return {element,dispose:()=>{controller.abort();clearTimeout(timer);}};
}
