"""Hardening documentale 1.0.0: nessuna scrittura o connessione ai servizi."""
import argparse,hashlib,json,re,unicodedata
from datetime import date,datetime,timezone
from pathlib import Path
from urllib.parse import unquote
BASE=Path(__file__).resolve().parent
def norm(s):return unicodedata.normalize('NFKC',s).strip().casefold()
def strict_object(pairs):
    out={};seen=set()
    for k,v in pairs:
        key=norm(k)
        if key in seen:raise ValueError('chiave JSON duplicata: '+k)
        seen.add(key);out[k]=v
    return out
def decode(s):
    def invalid(x):raise ValueError('numero JSON non finito: '+x)
    return json.loads(s,object_pairs_hook=strict_object,parse_constant=invalid)
def frontmatter_text(text):
    lines=text.lstrip('\ufeff').splitlines()
    if not lines or lines[0]!='---':raise ValueError('frontmatter assente')
    try:end=lines.index('---',1)
    except ValueError:raise ValueError('frontmatter non chiuso')
    meta={};seen=set()
    for line in lines[1:end]:
        if not line.strip():continue
        key,sep,value=line.partition(':');key=key.strip()
        if not sep or not key:raise ValueError('campo non valido')
        if norm(key) in seen:raise ValueError('campo duplicato: '+key)
        seen.add(norm(key));meta[key]=decode(value.strip())
    return meta,'\n'.join(lines[end+1:])
def prose(body):
    out=[];fence=None
    for line in body.splitlines():
        m=re.match(r'^\s*([`]{3,}|~{3,})',line)
        if m:
            token=m[1]
            if fence is None:fence=token
            elif token[0]==fence[0] and len(token)>=len(fence):fence=None
        elif fence is None:out.append(line)
    if fence:raise ValueError('blocco letterale non chiuso')
    return '\n'.join(out)
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def calendar(value,nullable=False):
    if value is None and nullable:return None
    if not isinstance(value,str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}',value):raise ValueError('data non ISO')
    return date.fromisoformat(value)
def strings(value,name):
    if not isinstance(value,list) or not all(isinstance(x,str) and x.strip() and x==x.strip() for x in value):raise ValueError(name+': array di stringhe non valide')
    if len({norm(x) for x in value})!=len(value):raise ValueError(name+': duplicati normalizzati')
def check_declaration(meta,body,contract):
    """Verify the published representation. Office checks authority against the immutable intake before staging."""
    match=re.search(r'^> Dichiarazione del richiedente \(senza verifica tecnica indipendente\)\n'
                    r'((?:> [^\n]+\n){1,10})\nFonte Office · issue #([1-9]\d*) · (\d{4}-\d\d-\d\d)\n'
                    r'<!-- AOP-REQUEST-V1 ([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12} [1-9]\d* ([1-9]\d*) [a-f0-9]{20} (\d{13}) ([1-9]\d?(?:,[1-9]\d?)*)) ([a-f0-9]{64}) -->$',body,re.M)
    if not match:raise ValueError('provenienza Office non valida')
    quotes=[line[2:] for line in match[1].splitlines()]
    ids=match[7].split(',')
    if (len(quotes)!=len(ids) or len(set(ids))!=len(ids) or match[2]!=match[5]
        or datetime.fromtimestamp(int(match[6])/1000,timezone.utc).date().isoformat()!=match[3]
        or hashlib.sha256((match[4]+'\n'+'\n'.join(quotes)).encode()).hexdigest()!=match[8]):
        raise ValueError('impronta dichiarazione non valida')
    headings=contract['schemas'][meta['schema']]['sections']
    if (meta['fonti'] or meta['tipo'] in ('indice','fonte','estratto') or meta.get('entita') or meta.get('alias')
        or meta.get('riguarda') or meta.get('sintesi')!='Dichiarazione del richiedente'
        or any(line.strip() and not line.startswith('# ') and line not in ['## '+h for h in headings]
               for line in (body[:match.start()]+body[match.end():]).splitlines())):
        raise ValueError('contenuto estraneo alla dichiarazione')

def check_meta(meta,body,contract,sources,as_of):
    unknown=set(meta)-set(contract['allowed']);missing=set(contract['required'])-set(meta)
    if unknown:raise ValueError('campi sconosciuti: '+','.join(sorted(unknown)))
    if missing:raise ValueError('campi obbligatori assenti: '+','.join(sorted(missing)))
    if not isinstance(meta['id'],str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]*',meta['id']):raise ValueError('ID non valido')
    if meta['tipo'] not in contract['types']:raise ValueError('tipo sconosciuto')
    if meta['stato'] not in contract['states']:raise ValueError('stato editoriale sconosciuto')
    if meta['temporalita'] not in contract['temporalities']:raise ValueError('temporalita sconosciuta')
    for key in ['aggiornato_il','verificato_il']:
        d=calendar(meta[key])
        if d>as_of:raise ValueError('data futura: '+key)
    for key in ['fonti','alias','riguarda']:strings(meta[key],key)
    if set(meta['fonti'])-set(sources):raise ValueError('fonte non registrata')
    if 'AOP-REQUEST-V1' in body:check_declaration(meta,body,contract)
    elif not meta['fonti'] and meta['tipo']!='indice':raise ValueError('pagina fattuale senza fonti')
    if not isinstance(meta['sintesi'],str) or not meta['sintesi'].strip() or len(meta['sintesi'])>500:raise ValueError('sintesi assente o troppo lunga')
    if meta['schema'] not in contract['schemas']:raise ValueError('schema non registrato')
    schema=contract['schemas'][meta['schema']]
    if schema['type']!=meta['tipo']:raise ValueError('tipo incompatibile con schema')
    if 'versione_regole' in meta and meta['versione_regole']!=contract['rules_version']:raise ValueError('versione regole non registrata')
    visible=prose(body);heads=re.findall(r'(?m)^#{1,6}\s+(.+)$',visible)
    if len(re.findall(r'(?m)^# ',visible))!=1:raise ValueError('H1 non univoco')
    positions=[]
    for heading in schema['sections']:
        if heads.count(heading)!=1 or len(re.findall(r'(?m)^## '+re.escape(heading)+r'$',visible))!=1:raise ValueError('sezione H2 mancante o duplicata: '+heading)
        positions.append(heads.index(heading))
    if positions!=sorted(positions):raise ValueError('ordine sezioni non valido')
    if meta['schema']!='wiki.template.v1' and meta['stato']=='consolidato' and re.search(r'\{\{[^{}]+\}\}|\bTODO_COMPILARE\b',visible):raise ValueError('placeholder in pagina consolidata')
    entities=meta.get('entita',[])
    if not isinstance(entities,list):raise ValueError('entita non array')
    seen=set()
    for e in entities:
        if not isinstance(e,dict) or set(e)!={'id','classe','nome','alias'}:raise ValueError('campi entita non validi')
        if not isinstance(e['id'],str) or not re.fullmatch(r'ENT-[A-Z0-9][A-Z0-9-]*',e['id']) or e['id'] in seen:raise ValueError('ID entita duplicato/non valido')
        seen.add(e['id'])
        if e['classe'] not in contract['entity_classes'] or not isinstance(e['nome'],str) or not e['nome'].strip():raise ValueError('classe/nome entita non valido')
        strings(e['alias'],'alias entita')
    return visible
def within(v,relative):
    if not isinstance(relative,str) or not relative or '\\' in relative or re.match(r'^[a-zA-Z][a-zA-Z0-9+.-]*:',relative) or relative.startswith('/'):raise ValueError('percorso relativo non valido')
    p=(v/relative).resolve()
    if not p.is_relative_to(v.resolve()):raise ValueError('percorso fuori vault')
    return p
def records(body,contract,v,sources,as_of):
    found=[]
    if any(x!='wiki-records-v1' for x in re.findall(r'(?m)^`{3}(wiki-records-[^\s]+)',body)):raise ValueError('schema record non registrato')
    pattern=r'(?ms)^```wiki-records-v1\s*\n(.*?)^```\s*$'
    for match in re.finditer(pattern,body):
        obj=decode(match[1])
        if set(obj)!={'schema','records'} or obj['schema']!=contract['record_schema'] or not isinstance(obj['records'],list):raise ValueError('blocco record non valido')
        for r in obj['records']:
            common=set(contract['record_common_fields'])
            extras={k:set(v) for k,v in contract['record_extra_fields'].items()}
            if not isinstance(r,dict) or r.get('classe') not in extras:raise ValueError('classe record sconosciuta')
            if set(r)!=common|extras[r['classe']]:raise ValueError('campi record non validi')
            if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._:-]*',r['id']):raise ValueError('ID record non valido')
            if r['natura'] not in contract['natures']:raise ValueError('natura sconosciuta')
            if r['natura'] in ['dichiarazione','decisione'] and (not isinstance(r['autore'],str) or not r['autore'].strip()):raise ValueError('attribuzione assente')
            if not all(isinstance(r[k],str) and r[k].strip() for k in ['oggetto','versione','testo','limiti']):raise ValueError('record senza oggetto/versione/testo/limiti')
            observed=calendar(r['osservato_il'],True)
            if observed and observed>as_of:raise ValueError('osservazione futura')
            if not isinstance(r['evidenze'],list):raise ValueError('evidenze non array')
            if not r['evidenze'] and r['natura'] not in ['ipotesi','informazione_non_disponibile','proposta']:raise ValueError('record senza evidenza')
            for e in r['evidenze']:
                if not isinstance(e,dict) or set(e)!={'fonte','snapshot','righe','livello'}:raise ValueError('evidenza non strutturata')
                if e['fonte'] not in sources:raise ValueError('evidenza con fonte assente')
                src=sources[e['fonte']];allowed={src['excerpt']}|{h['excerpt'] for h in src.get('history',[])}
                if e['snapshot'] not in allowed:raise ValueError('snapshot non appartenente alla fonte')
                p=within(v,e['snapshot']);expected_hash=src.get('excerpt_sha256') if e['snapshot']==src['excerpt'] else next(h['excerpt_sha256'] for h in src.get('history',[]) if h['excerpt']==e['snapshot'])
                if not expected_hash or digest(p)!=expected_hash:raise ValueError('hash evidenza alterato')
                total=len(p.read_text(encoding='utf-8-sig').splitlines());rr=e['righe']
                if not isinstance(rr,list) or len(rr)!=2 or not all(isinstance(n,int) and not isinstance(n,bool) for n in rr) or not 1<=rr[0]<=rr[1]<=total:raise ValueError('intervallo evidenza non valido')
                if e['livello'] not in contract['proof_levels']:raise ValueError('livello evidenza sconosciuto')
            cls=r['classe']
            if cls=='verifica':
                if r['livello'] not in contract['proof_levels'] or r['esito'] not in contract['outcomes']:raise ValueError('livello/esito sconosciuto')
                executed=calendar(r['data_esecuzione'],True)
                if executed and executed>as_of:raise ValueError('esecuzione futura')
                if r['esito']=='non_eseguita' and executed is not None:raise ValueError('prova non eseguita con data inventata')
                if r['esito'] in ['pass','fail','parziale'] and executed is None:raise ValueError('prova eseguita senza data')
                if r['esito']=='pass' and not any(e['livello']==r['livello'] for e in r['evidenze']):raise ValueError('PASS senza evidenza del livello dichiarato')
            if cls=='runtime' and r['stato_operativo'] not in contract['runtime_states']:raise ValueError('runtime sconosciuto')
            if cls=='versione':
                if r['canale'] not in contract['release_channels']:raise ValueError('canale sconosciuto')
                if not isinstance(r['valore'],str) or not r['valore'].strip():raise ValueError('versione non valida')
                if r['build'] is not None and not isinstance(r['build'],str):raise ValueError('build non stringa')
                if r['codice'] is not None and (isinstance(r['codice'],bool) or not isinstance(r['codice'],int) or r['codice']<0):raise ValueError('codice versione non valido')
            if cls=='decisione' and (r['natura']!='decisione' or not isinstance(r['autore'],str) or not r['autore'].strip()):raise ValueError('decisione senza autore')
            if cls=='incidente' and r['esito'] not in contract['outcomes']:raise ValueError('esito incidente sconosciuto')
            if cls=='relazione':
                if r['predicato'] not in contract['predicates']:raise ValueError('predicato sconosciuto')
                start=calendar(r['valido_dal'],True);end=calendar(r['valido_al'],True)
                if start and end and end<start:raise ValueError('validita invertita')
                if r['da']==r['a']:raise ValueError('autorelatore non ammesso')
            found.append(r)
    return found
def run(v,changed=True,paths=None,as_of=None):
    BASE=v/'99_Controllo/strumenti'
    contract=decode((BASE/'contratto_documentale.json').read_text(encoding='utf-8'));legacy=decode((BASE/'legacy_documenti.json').read_text(encoding='utf-8'))
    reg=decode((v/'99_Controllo/evidenze/fonti.json').read_text(encoding='utf-8-sig'));sources={s['id']:s for s in reg['sources']}
    all_files=sorted(p.relative_to(v).as_posix() for p in v.rglob('*.md') if p.relative_to(v).as_posix()!='AGENTS.md')
    force=set(paths or []);errors=[];strict=[];legacy_count=0;pages={};ids={};entities={};alias_targets={};all_records=[]
    if not paths: raise ValueError('An exact changed Markdown manifest is required')
    as_of=as_of or datetime.now().astimezone().date()
    for rel in all_files:
        p=v/rel
        if rel in legacy.get('protected',{}):
            if digest(p)!=legacy['protected'][rel]:errors.append(rel+': file protetto cambiato')
            continue
        try:
            meta,body=frontmatter_text(p.read_text(encoding='utf-8-sig'))
            if meta['id'] in ids:raise ValueError('ID pagina duplicato con '+ids[meta['id']])
            ids[meta['id']]=rel;pages[rel]=(meta,body)
            if rel in legacy['pages'] and meta['id']!=legacy['pages'][rel]['id']:raise ValueError('ID stabile modificato')
            if rel in legacy.get('immutable',{}):
                if digest(p)!=legacy['immutable'][rel]:raise ValueError('estratto immutabile modificato')
                continue
            entry=legacy['pages'].get(rel)
            legacy_changed=entry is not None and digest(p)!=entry.get('sha256')
            enforce=bool(meta.get('schema')) or rel in force or entry is None or legacy_changed
            if not enforce:
                if meta['id']!=legacy['pages'][rel]['id']:raise ValueError('ID legacy cambiato senza migrazione')
                legacy_count+=1;continue
            visible=check_meta(meta,body,contract,sources,as_of);strict.append(rel)
            for e in meta.get('entita',[]):
                if e['id'] in entities:raise ValueError('entita definita due volte')
                entities[e['id']]={'page':rel,**e}
            for alias in meta['alias']:
                alias_targets.setdefault(norm(alias),set()).add(rel)
            for r in records(body,contract,v,sources,as_of):all_records.append((rel,r))
        except (ValueError,KeyError,TypeError,OSError) as e:errors.append(rel+': '+str(e))
    for rel in strict:
        meta,body=pages[rel]
        for ref in meta['riguarda']:
            if ref not in entities:errors.append(rel+': entita non definita '+ref)
        for sid in meta['fonti']:
            if meta['tipo'] not in ['fonte','estratto'] and '[[%s'%sources[sid]['card'].removesuffix('.md') not in prose(body):errors.append(rel+': citazione non visibile '+sid)
    for entity in entities.values():
        for alias in [entity['nome']]+entity['alias']:alias_targets.setdefault(norm(alias),set()).add(entity['page'])
    for alias,targets in alias_targets.items():
        if len(targets)>1:errors.append('alias ambiguo: '+alias+' -> '+', '.join(sorted(targets)))
    rids={};arcs=[]
    for rel,r in all_records:
        if r['id'] in rids:errors.append(rel+': ID record duplicato')
        rids[r['id']]=(rel,r)
        if r['classe']=='relazione':arcs.append((rel,r))
    edge_keys=set();part_graph={}
    def identity(x):
        if x in entities:return entities[x]['classe']
        if x in ids:return 'documento'
        if x in rids and rids[x][1]['classe']=='enunciato':return 'affermazione'
        return None
    for rel,r in arcs:
        a,b=identity(r['da']),identity(r['a']);pred=r['predicato']
        if not a or not b:errors.append(rel+': estremo relazione assente');continue
        good=(pred=='documenta' and a=='documento' and b in contract['entity_classes']) or (pred=='ospitato_su' and a=='servizio' and b=='sistema') or (pred=='contraddice' and a==b=='affermazione') or (pred=='sostituisce' and a==b) or (pred in ['dipende_da','parte_di'] and a in contract['entity_classes'] and b in contract['entity_classes'])
        if not good:errors.append(rel+': firma relazione incompatibile')
        endpoints=tuple(sorted([r['da'],r['a']])) if pred=='contraddice' else (r['da'],r['a'])
        key=(pred,*endpoints,r['valido_dal'],r['valido_al'])
        if key in edge_keys:errors.append(rel+': relazione duplicata')
        edge_keys.add(key)
        if pred=='contraddice' and r['da']>r['a']:errors.append(rel+': contraddizione non canonica')
        if pred=='parte_di':part_graph.setdefault(r['da'],[]).append(r['a'])
    def cycle(node,trail,done):
        if node in trail:return True
        if node in done:return False
        trail=trail|{node}
        if any(cycle(n,trail,done) for n in part_graph.get(node,[])):return True
        done.add(node);return False
    if any(cycle(n,set(),set()) for n in part_graph):errors.append('ciclo parte_di')
    templates=list((v/'95_Template').rglob('*.md'))
    if len(templates)>8:errors.append('piu di otto template')
    return {'tool_version':contract['version'],'rules_version':contract['rules_version'],'passed':not errors,'strict_pages':len(strict),'strict_paths':strict,'legacy_pages':legacy_count,'immutable_excerpts':len(legacy['immutable']),'entities':len(entities),'records':len(all_records),'templates':len(templates),'errors':errors,'limits':contract['limits']}
def main():
    ap=argparse.ArgumentParser();ap.add_argument('--vault',type=Path,required=True);ap.add_argument('--changed',action='store_true',default=True);ap.add_argument('--paths',nargs='*');ap.add_argument('--as-of');args=ap.parse_args()
    try:
        result=run(args.vault,args.changed,args.paths,date.fromisoformat(args.as_of) if args.as_of else None);print(json.dumps(result,ensure_ascii=False,indent=2));raise SystemExit(0 if result['passed'] else 1)
    except (OSError,ValueError,KeyError,TypeError) as e:
        print(json.dumps({'passed':False,'execution_error':str(e)},ensure_ascii=False));raise SystemExit(3)
if __name__=='__main__':main()
