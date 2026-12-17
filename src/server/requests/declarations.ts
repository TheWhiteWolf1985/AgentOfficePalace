import {check, type RequestRow} from './contract.js';
import {canonical, fingerprint} from './security.js';
import type {RequestStore} from './store.js';

export const declarationHelp = 'For a fact explicitly supplied for documentation in the original intake, use the listed one-based criterion numbers. In a new note use fonti: [], sintesi: "Dichiarazione del richiedente", H1 equal to file stem, required H2 headings, and only {{office:1}} or {{office:1,2}} on a line under the relevant heading. Office inserts the exact authorized words and provenance. No inference or independent verification. Other files may only add a bare [[path/to/note]] line to existing indexes. If a draft already exists use new write keys and stage the full set with reason, then repeat all reviews.';
const marker=/^\{\{office:([1-9]\d?(?:,[1-9]\d?)*)\}\}$/m;
const reserved=/AOP-REQUEST-V1|\{\{office:/i;
// In chat the instruction can follow the fact. Keep the complete criterion
// in the signed intake, but never quote the trailing routing instruction.
const trailingIntent=/^(.+?)\s+\((?:segnalo|annotalo|registralo|documentalo|riportalo|inseriscilo|salvalo) (?:anche )?nel second brain(?: perch[èée] è (?:un['’ ]|una )informazione (?:tecnica )?importante)?[.!]?\)$/iu;
const disclosure=/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>[\]{}|\\\x60*~@#]|\b(?:secret\w*|password\w*|token\w*|credenzial\w*|private|privat[oaie]|riservat\w*|confidenzial\w*|non pubblic\w*|non divulg\w*|chiave|api[_ -]?key|bearer|auth\w*|https?|sk-|ssh-|ftp|cookie|pin|otp)\b|[\w+/=-]{30,}/iu;

// Only immutable submit/link text can supply a declaration. Neither the issue
// body (editable) nor the latest clarification or an agent's draft is a source.
export function declarations(store:RequestStore,instance:string,row:RequestRow) {
  if(!row.authorization||!row.acceptedBy||!row.issue||!row.documentBase||row.clarifications.length)return [];
  const op=row.linkedIssue?'link':'submit';
  const scope=canonical([instance,row.office,row.requester,op]);
  const c=store.db.prepare('SELECT fingerprint FROM commands WHERE request_id=? AND scope=?').get(row.id,scope) as {fingerprint:string}|undefined;
  if(!c)return [];
  const original=store.db.prepare("SELECT payload FROM events WHERE request_id=? AND kind='validator-refresh' ORDER BY seq LIMIT 1").get(row.id) as {payload:string}|undefined;
  const policyHash=original?JSON.parse(original.payload).previous:row.policyHash;
  const prefix={op,office:row.office,title:row.title,criteria:row.criteria,policyHash,...(row.linkedIssue?{issue:row.linkedIssue}:{})};
  // take may append required sources. Match only a prefix covered by the original command.
  const specs=row.sources??[];
  if(![undefined,...specs.map((_,i)=>specs.slice(0,i+1)),[]].some(sources=>
    c.fingerprint===fingerprint(canonical({...prefix,...(sources?{sources}:{})}))))return [];
  return row.criteria.flatMap((criterion,i)=>{
    const match=trailingIntent.exec(criterion)??/^(?:documenta(?:re)?|registra(?:re)?|annota(?:re)?|riporta(?:re)?|inserisci|inserire|salva(?:re)?|dichiarazione (?:del )?richiedente|testo da documentare|informazione da documentare|dato fornito dall.utente)(?:\s*:\s*| (?:il fatto )?che )(.+)$/iu.exec(criterion);
    if(!match||disclosure.test(criterion)||/non (?:scrivere|documentare|registrare|riportare|inserire)|\b(?:verifica(?:re)?|ipotizza(?:re)?|presumi|supponi|deduci)\b/iu.test(criterion))return [];
    const quote=match[1].trim();
    if(quote.length<3||quote.length>400||quote!==quote.normalize('NFC'))return [];
    return [{index:i+1,quote}];
  });
}
type Choices=ReturnType<typeof declarations>;
function block(row:RequestRow,instance:string,choices:Choices,list:string){
  const indices=list.split(',').map(Number);
  check(indices.length<=10&&new Set(indices).size===indices.length,'INVALID_REQUEST_SOURCE',409);
  const quotes=indices.map(index=>{
    const item=choices.find(c=>c.index===index);
    check(item,'UNAUTHORIZED_REQUEST_SOURCE',403);
    return item.quote;
  });
  const principal=fingerprint(canonical([instance,row.office,row.requester])).slice(0,20);
  const facts=[row.id,row.issue!.repositoryId,row.issue!.number,principal,row.receivedAt,list].join(' ');
  const digest=fingerprint(facts+'\n'+quotes.join('\n'));
  return ['> Dichiarazione del richiedente (senza verifica tecnica indipendente)',
    ...quotes.map(v=>'> '+v),'','Fonte Office · issue #'+row.issue!.number+' · '+new Date(row.receivedAt).toISOString().slice(0,10),
    '<!-- AOP-REQUEST-V1 '+facts+' '+digest+' -->'].join('\n');
}

export function renderDeclaration(row:RequestRow,instance:string,choices:Choices,content:string){
  check(!/AOP-REQUEST-V1/i.test(content),'FORGED_REQUEST_SOURCE',403);
  const placeholder=marker.exec(content);
  if(!placeholder)return content;
  return content.replace(marker,()=>block(row,instance,choices,placeholder[1]));
}

// Applies equally to text drafts, binary uploads, retries and rework.
export async function verifyDeclarations(row:RequestRow,instance:string,choices:Choices,pages:Map<string,string>,readBase:(path:string)=>Promise<string|null>){
  const notes=[...pages].filter(([,body])=>reserved.test(body));
  if(!notes.length)return;
  check(notes.length===1,'INVALID_REQUEST_SOURCE',409);
  const [file,body]=notes[0];
  const citation=/^<!-- AOP-REQUEST-V1 \S+ \d+ \d+ \S+ \d+ ([0-9,]+) [a-f0-9]{64} -->$/m.exec(body);
  check(citation&&choices.length&&await readBase(file)===null,'UNAUTHORIZED_REQUEST_SOURCE',403);
  const exact=block(row,instance,choices,citation[1]);
  check(body.includes(exact),'FORGED_REQUEST_SOURCE',403);
  const rest=body.replace(exact,'');
  const split=rest.split('\n---\n');
  check(split.length===2&&rest.startsWith('---\n')&&!reserved.test(rest),'INVALID_REQUEST_SOURCE',409);
  const fields=new Map(split[0].slice(4).split('\n').map(l=>[l.slice(0,l.indexOf(':')),l.slice(l.indexOf(':')+1).trim()]));
  const title=file.split('/').at(-1)!.slice(0,-3);
  const allowedFields=['id','tipo','fonti','stato','aggiornato_il','verificato_il','temporalita','schema','sintesi','alias','riguarda','versione_regole'];
  check(/^[\p{L}\p{N} ()_-]+$/u.test(title)&&(row.title.includes(title)||row.criteria.some(c=>c.includes(file)||c.includes(title)))&&
    fields.size===split[0].slice(4).split('\n').length&&[...fields.keys()].every(k=>allowedFields.includes(k))&&
    fields.get('fonti')==='[]'&&['alias','riguarda'].every(k=>!fields.has(k)||fields.get(k)==='[]')&&
    fields.get('sintesi')==='"Dichiarazione del richiedente"'&&
    split[1].split('\n').every(l=>!l.trim()||l==='# '+title||/^## [^#]+$/.test(l)),
    'UNSUPPORTED_REQUEST_CLAIM',409);
  const link='[['+file.slice(0,-3)+']]';
  for(const [path,page] of pages){
    if(path===file)continue;
    const before=await readBase(path);
    check(before!==null&&!before.includes(link)&&page.split(link).length===2&&
      page.split('\n').some(line=>line===link||line==='- '+link)&&
      page.split('\n').filter(l=>l!==link&&l!=='- '+link).join('\n')===before,
      'UNSUPPORTED_REQUEST_CLAIM',409);
  }
}
