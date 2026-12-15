import {phaseLabel} from './request-phases';
import { h } from './dom';

/** Requester surface only. The same backend command service authorizes browser and MCP. */
export function officeRequestsPanel(){
  const status=h('p',{role:'status','aria-live':'polite'}),office=h('select',{'aria-label':'Ufficio destinatario'}),rules=h('pre',{style:'white-space:pre-wrap;max-height:18rem;overflow:auto'});
  const title=h('input',{type:'text',maxlength:200,'aria-label':'Titolo incarico'}),criteria=h('textarea',{rows:4,'aria-label':'Criteri di successo, uno per riga'});
  const sourceBox=h('textarea',{rows:3,'aria-label':'Fonti Markdown',placeholder:'pagine/esempio.md\n?fonti/facoltativa.md'});
  const issue=h('input',{type:'number',min:1,'aria-label':'Issue esistente da collegare (facoltativa)'}),request=h('input',{type:'text','aria-label':'Identificativo incarico'}),note=h('textarea',{rows:3,'aria-label':'Chiarimento'});
  const outcome=h('div'),receipt=h('p'),submit=h('button.btn',{type:'button'},'Invia incarico'),refresh=h('button.btn',{type:'button'},'Aggiorna stato'),clarify=h('button.btn',{type:'button'},'Invia chiarimento');
  let policyHash='',sequence:number|undefined,busy=false,loaded=false;
  const keys=new Map<string,string>();
  const key=(value:object)=>{const body=JSON.stringify(value);let k=keys.get(body);if(!k){k=crypto.randomUUID();keys.set(body,k);}return k;};
  async function call(operation:string,args:object){const response=await fetch('/api/requests/command',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({operation,arguments:args}),credentials:'same-origin',cache:'no-store'});
    const result=await response.json();if(!response.ok&&result.issues?.length)throw Error(result.issues.map((e:{index:number;length:number;limit:number})=>'Criterio '+(e.index+1)+': '+e.length+' caratteri, massimo '+e.limit).join(' · '));if(!response.ok)throw Error(result.error??'REQUESTS_UNAVAILABLE');return result;}
  async function work(go:()=>Promise<void>){if(busy)return;busy=true;for(const button of [submit,refresh,clarify])button.disabled=true;
    for(const field of [office,title,criteria,sourceBox,issue,request,note])field.disabled=true;
    try{status.textContent='Operazione in corso…';await go();}catch(e){status.textContent='Operazione non completata: '+(e instanceof Error?e.message:'servizio non disponibile');}
    finally{busy=false;for(const button of [submit,refresh,clarify])button.disabled=false;for(const field of [office,title,criteria,sourceBox,issue,request,note])field.disabled=false;}}
  async function policy(){policyHash='';sequence=undefined;rules.textContent='';if(!office.value)return;
    const result=await call('policy',{office:office.value});policyHash=result.policy.hash;rules.textContent=result.policy.guidance;status.textContent='Regole dell’ufficio caricate.';}
  async function download(file:{path:string;after:string;bytes:number}){
    const parts:Uint8Array<ArrayBuffer>[]=[];let offset=0;
    do{const result=await call('delivery',{office:office.value,request:request.value.trim(),file:file.path,offset}),chunk=result.file;
      if(chunk.path!==file.path||chunk.sha256!==file.after||chunk.bytes!==file.bytes||chunk.offset!==offset)throw Error('Consegna non coerente');
      const bytes=Uint8Array.from(atob(chunk.base64),(c:string)=>c.charCodeAt(0));parts.push(bytes);offset+=bytes.length;
      if(chunk.next===null)break;if(chunk.next!==offset||!bytes.length||offset>file.bytes)throw Error('Sequenza consegna non valida');
    }while(offset<file.bytes);
    const blob=new Blob(parts,{type:'text/markdown;charset=utf-8'}),buffer=await blob.arrayBuffer();
    const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',buffer))].map(n=>n.toString(16).padStart(2,'0')).join('');
    if(buffer.byteLength!==file.bytes||digest!==file.after)throw Error('Verifica integrità consegna fallita');
    const url=URL.createObjectURL(blob),link=h('a',{href:url,download:file.path.split('/').pop()!});link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    status.textContent='File scaricato e SHA-256 verificato.';
  }
  async function read(){checkRequest();const result=await call('status',{office:office.value,request:request.value.trim()});sequence=result.sequence;
    const delivery=await call('delivery',{office:office.value,request:request.value.trim()});
    outcome.replaceChildren(h('p',{},'Presa in carico: '+(result.intake==='taken'?'confermata dal Capo':'in attesa')),h('p',{},'Stato incarico: '+result.completion.state),
      h('p',{},result.completion.explanation),h('p',{},'Issue: '+(result.tracker?'#'+result.tracker.number+' · '+result.tracker.state:'registrazione in corso')));
    if(result.progress){
      const p=result.progress;
      outcome.append(h('p',{},[phaseLabel(p.phase),'Rev. '+result.revision,new Date(p.at).toLocaleString(),p.sha?.slice(0,12)].filter(Boolean).join(' · ')));
      if(p.recovery)outcome.append(h('p',{},p.recovery));
      for(const check of p.reviews)outcome.append(h('div',{},phaseLabel(check.stage)+' · '+check.actors.length+'/'+check.required+' attestazioni'));
    }
    if(result.rework)outcome.append(h('p',{},'Rilavorazione · '+result.rework.previous.slice(0,10)+' → '+result.rework.current.slice(0,10)+' · '+result.rework.reason));
    for(const s of result.sourceChecks?.results??[])outcome.append(h('div',{},'Fonte '+(s.index+1)+(s.required?' richiesta':' facoltativa')+' · '+s.status));
    if(result.blocked||result.anomaly)outcome.append(h('p',{},'Richiede attenzione: '+(result.anomaly??result.blocked.code)));
    if(delivery.delivery){const d=delivery.delivery;outcome.append(h('p',{},'Consegna verificata: '+d.sha),h('pre',{style:'white-space:pre-wrap'},Object.entries(d.evidence).map(([c,e])=>c+': '+e).join('\n')));
      if(d.changes)for(const file of d.changes.files){const button=h('button.btn',{type:'button'},'Scarica '+file.path);button.addEventListener('click',()=>void work(()=>download(file)));
        outcome.append(h('p',{},file.path+' · '+file.operation+' · SHA256 '+file.after+' ',button));}
      if(d.publication?.receipt)outcome.append(h('p',{},'Pubblicato su '+d.publication.target+' · commit '+d.publication.merge+' · ricevuta '+d.publication.receipt.digest));}
    status.textContent='Stato aggiornato. Un turno agente concluso non equivale alla consegna.';}
  function checkRequest(){if(!office.value||!request.value.trim())throw Error('Seleziona ufficio e identificativo incarico');}
  office.addEventListener('change',()=>void work(policy));
  submit.addEventListener('click',()=>void work(async()=>{
    if(!office.value||!policyHash||!title.value.trim())throw Error('Seleziona ufficio e titolo');
    const success=criteria.value.split('\n').map(s=>s.trim()).filter(Boolean);if(!success.length||success.length>20)throw Error('Inserisci da 1 a 20 criteri di successo');
    const sources=sourceBox.value.split('\n').map(s=>s.trim()).filter(Boolean).map(file=>({file:file.replace(/^\?\s*/,''),required:!file.startsWith('?')}));
    const op=issue.value?'link':'submit',args={office:office.value,title:title.value.trim(),criteria:success,...(sources.length?{sources}:{}),policyHash,...(issue.value?{issue:Number(issue.value)}:{})};
    const result=await call(op,{...args,key:key({op,...args})});request.value=result.request;receipt.textContent='Ricevuta: '+result.request+' — ricevuto, in attesa di registrazione e presa in carico.';status.textContent='Incarico ricevuto. Conserva l’identificativo della ricevuta.';
  }));
  refresh.addEventListener('click',()=>void work(read));
  clarify.addEventListener('click',()=>void work(async()=>{
    checkRequest();if(sequence===undefined||!note.value.trim())throw Error('Aggiorna lo stato e scrivi il chiarimento');
    const args={office:office.value,request:request.value.trim(),sequence,text:note.value.trim()};
    await call('clarify',{...args,key:key(args)});note.value='';await read();status.textContent='Chiarimento registrato; il Capo deve adottare la revisione.';
  }));
  const element=h('div.office-requests',{},status,h('label',{},'Ufficio',office),h('details',{},h('summary',{},'Regole approvate dell’ufficio'),rules),
    h('section',{},h('h4',{},'Nuovo incarico'),h('label',{},'Titolo',title),h('label',{},'Criteri di successo (1–20, uno per riga, massimo 500 caratteri ciascuno)',criteria),h('label',{},'Fonti Markdown (una per riga, ? per una fonte facoltativa)',sourceBox),h('label',{},'Issue esistente (facoltativa)',issue),submit,receipt),
    h('section',{},h('h4',{},'Stato e chiarimenti'),h('label',{},'Identificativo dalla ricevuta',request),refresh,outcome,h('label',{},'Chiarimento',note),clarify));
  return {element,load:()=>{if(loaded)return;void work(async()=>{const result=await call('offices',{});office.replaceChildren(...result.offices.map((o:any)=>h('option',{value:o.id},o.name)));
    await policy();loaded=true;if(result.next)status.textContent='Sono disponibili altri uffici: usa il client MCP per la consultazione paginata.';});}};
}
