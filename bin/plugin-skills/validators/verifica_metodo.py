"""Controllo complementare consultivo; non sostituisce wiki.py o la revisione semantica."""
import argparse, importlib.util, json, re
from pathlib import Path

def load_checker(path):
    spec=importlib.util.spec_from_file_location('wiki_locale',path)
    mod=importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    return mod

def check(vault):
    v=Path(vault).resolve(); core=load_checker(Path(__file__).with_name('wiki.py'))
    registry=core.load(v/'99_Controllo/evidenze/fonti.json')
    roots=core.load(v/'99_Controllo/evidenze/roots.json')['roots']
    errors=[]; tested=0
    for s in registry['sources']:
        sid=s['id']
        if s['root'] not in roots: errors.append(sid+': radice sconosciuta')
        ranges=s.get('ranges',[])
        if any(not isinstance(r,list) or len(r)!=2 or not all(isinstance(n,int) for n in r) or not 1<=r[0]<=r[1]<=s.get('line_count',0) for r in ranges):
            errors.append(sid+': intervallo/copertura non valido')
        for name in ['path','card','excerpt']:
            p=Path(s.get(name,''))
            if p.is_absolute() or '..' in p.parts: errors.append(sid+': percorso relativo non sicuro '+name)
        for relative in s.get('pages',[]):
            path=(v/relative).resolve()
            if not path.is_relative_to(v):
                errors.append(sid+': pagina fuori vault'); continue
            if not path.is_file(): continue # wiki.py segnala pagina mancante/dipendenze
            meta,body=core.frontmatter(path)
            tested+=1
            target=s['card'].removesuffix('.md')
            citations=[m.split('|',1)[0].split('#',1)[0].removesuffix('.md') for m in re.findall(r'\[\[([^\]\n]+)\]\]',core.prose(body))]
            if target not in citations: errors.append(relative+': manca citazione visibile '+sid)
    return {'passed':not errors,'errors':errors,'source_page_pairs':tested,'limits':['Solo citazioni visibili, intervalli e percorsi dichiarati; non accuratezza semantica, runtime, concorrenza o copertura integrale.']}

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__); parser.add_argument('--vault',type=Path,required=True)
    args=parser.parse_args()
    try:
        report=check(args.vault); print(json.dumps(report,ensure_ascii=True,indent=2)); raise SystemExit(0 if report['passed'] else 1)
    except (OSError,ValueError,KeyError,TypeError) as e:
        print(json.dumps({'passed':False,'execution_error':str(e)})); raise SystemExit(3)
