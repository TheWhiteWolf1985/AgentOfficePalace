import { check, RequestError } from './contract.js';

export const REGISTRY = '99_Controllo/evidenze/fonti.json';
export const REGISTRY_LIMIT = 4_194_304;

// Restrict the transformation to the JSON-style frontmatter supported by wiki.py.
export function backlinks(original: Buffer, pages: Map<string,Buffer>) {
  try {
    const data = JSON.parse(original.toString('utf8'));
    const encode = () => Buffer.from(JSON.stringify(data,null,2)+'\n');
    // Refuse ambiguous, noncanonical or lossy JSON. Never reformat other fields.
    check(encode().equals(original) && Array.isArray(data.sources),'WIKI_REGISTRY_FORMAT',409);
    const known = new Map<string,string[]>();
    for(const source of data.sources){
      check(typeof source.id==='string' && !known.has(source.id) && Array.isArray(source.pages) &&
        source.pages.every((p:unknown)=>typeof p==='string') && new Set(source.pages).size===source.pages.length,'WIKI_REGISTRY_FORMAT',409);
      known.set(source.id,source.pages);
    }
    for(const [name,bytes] of pages){
      const header=/^---\n([\s\S]*?)\n---(?:\n|$)/.exec(bytes.toString('utf8').replace(/\r\n/g,'\n'));
      check(header,'WIKI_FRONTMATTER',409);
      const field=(key:string)=>{
        const matches=header[1].split('\n').filter(l=>l.startsWith(key+':'));
        check(matches.length===1,'WIKI_FRONTMATTER',409);
        return JSON.parse(matches[0].slice(key.length+1));
      };
      const type=field('tipo'),ids=field('fonti');
      check(typeof type==='string' && Array.isArray(ids) && ids.every(id=>known.has(id)),'WIKI_UNKNOWN_SOURCE',409);
      const refs = new Set<string>(['fonte','estratto'].includes(type)?[]:ids);
      for(const [id,paths] of known){
        const index=paths.indexOf(name);
        if(refs.has(id)){if(index<0)paths.push(name);}
        else if(index>=0)paths.splice(index,1);
      }
    }
    return encode();
  } catch(e) {
    if(e instanceof RequestError)throw e;
    throw new RequestError('WIKI_METADATA_INVALID',409);
  }
}
