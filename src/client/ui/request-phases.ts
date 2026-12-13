const phases:Record<string,string>={
  registering:'Registrazione', 'awaiting-chief':'Presa in carico', writing:'Redazione',rework:'Rilavorazione',analysis:'Analisi',editing:'Revisione editoriale',
  'awaiting-pr':'Apertura PR','chief-review':'Approvazione del Capo','awaiting-merge':'Attesa merge',publishing:'Pubblicazione',
  'awaiting-delivery':'Pubblicato, da consegnare','awaiting-closure':'Consegna attestata, da chiudere','closure-recorded':'Chiusura registrata',completed:'Completato',blocked:'In attesa di verifica',
};
export const phaseLabel=(name:string)=>phases[name]??name;
