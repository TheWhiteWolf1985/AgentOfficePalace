import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestFixture } from './support/request-fixture.js';
import { declarations,renderDeclaration,verifyDeclarations } from '../src/server/requests/declarations.js';

const note='pages/Demo.md',link='indexes/Home.md';
const meta='---\nfonti: []\nsintesi: "Dichiarazione del richiedente"\n---\n# Demo\n';
const quote='Nel simulatore la luce vale 22 lux.';
async function intake(t:any){
  const f=requestFixture(t);
  const {request}=await f.submit({title:'Documenta Demo',criteria:['Documenta: '+quote,'Crea pages/Demo.md','Documenta: password molto privata']});
  const row=f.store.get(request)!;
  await f.provider.assertOwner(f.binding,f.instance);
  const registered={...row,issue:{issueId:1,number:8,server:f.binding.server,repositoryId:1,marker:request,state:'open' as const,observedAt:100},acceptedBy:'chief',documentBase:'a'.repeat(40)};
  const choices=declarations(f.store,f.instance,registered);
  const render=(body:string)=>renderDeclaration(registered,f.instance,choices,body);
  const verify=(value:string,other='Home\n[[pages/Demo]]\n')=>verifyDeclarations(registered,f.instance,choices,new Map([[note,value],[link,other]]),async file=>file===note?null:'Home\n');
  return {...f,row:registered,choices,render,verify};
}
test('request declaration binds the complete authorized quotation to the original authenticated intake',async t=>{
  const f=await intake(t);
  assert.deepEqual(f.choices,[{index:1,quote}]);
  const body=f.render(meta+'{{office:1}}\n');
  assert.match(body,/22 lux/);assert.match(body,/issue #8/);
  assert.ok(body.includes(f.row.id)&&!body.includes(f.row.requester)&&!body.includes('password'));
  await f.verify(body);
  for(const row of [{...f.row,criteria:['Documenta: Dato sostituito']},{...f.row,requester:'other'},{...f.row,authorization:undefined}]){
    assert.deepEqual(declarations(f.store,f.instance,row),[]);
  }
  assert.deepEqual(declarations(f.store,'another-instance',f.row),[]);
});
test('one project detail from chat, four variants and two links without an attachment or technical test',async t=>{
  const f=requestFixture(t);
  const {request}=await f.submit({title:'Documentare la funzione e la conservazione delle superfici CAD per il calcolo di K',
    criteria:['Documenta: La superficie CAD serve al calcolo di K.',
      'Registrare che la superficie va conservata nei modelli.',
      'Documenta: Ti confermo che è presente nelle quattro varianti della serie NEVE.',
      'Creare pages/Superfici CAD.md e collegarla all’indice e al progetto.']});
  const row={...f.store.get(request)!,issue:{issueId:1,number:16,server:f.binding.server,repositoryId:1,marker:request,state:'open' as const,observedAt:100},acceptedBy:'chief',documentBase:'a'.repeat(40)};
  const choices=declarations(f.store,f.instance,row);
  assert.deepEqual(choices.map(c=>c.index),[1,2,3]);
  const body=renderDeclaration(row,f.instance,choices,meta.replace('# Demo','# Superfici CAD')+'{{office:1,2,3}}\n');
  const check=(text:string)=>verifyDeclarations(row,f.instance,choices,new Map([
    ['pages/Superfici CAD.md',text],[link,'Home\n[[pages/Superfici CAD]]\n'],['pages/Progetto.md','Progetto\n- [[pages/Superfici CAD]]\n']
  ]),async path=>path===link?'Home\n':path==='pages/Progetto.md'?'Progetto\n':null);
  await check(body);
  assert.match(body,/quattro varianti/);assert.match(body,/senza verifica tecnica indipendente/);
  await assert.rejects(check(body.replace('quattro varianti','cinque varianti')),/FORGED_REQUEST_SOURCE/);
  await assert.rejects(check(body+'È presente anche nella quinta variante.\n'),/UNSUPPORTED_REQUEST_CLAIM/);
});
test('unverified request sources, fabricated claims, altered digests and unrelated content are rejected',async t=>{
  const f=await intake(t);
  for(const index of [2,3,7])assert.throws(()=>f.render(meta+'{{office:'+index+'}}'),/UNAUTHORIZED_REQUEST_SOURCE/);
  const body=f.render(meta+'{{office:1}}\n');
  assert.throws(()=>f.render(body),/FORGED_REQUEST_SOURCE/);
  for(const forged of [body.replace('22 lux','82 lux'),body.replace(f.row.id,'invented'),body+'Collaudo superato.\n',body.replace('fonti: []','fonti: ["invented"]')]){
    await assert.rejects(f.verify(forged),/REQUEST_SOURCE|UNSUPPORTED_REQUEST_CLAIM/);
  }
  await assert.rejects(f.verify(body,'Home\nUn altro dato\n[[pages/Demo]]\n'),/UNSUPPORTED_REQUEST_CLAIM/);
});
