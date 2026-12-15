import { RequestError } from './contract.js';

// Keep this boundary closed. No process output, paths, source IDs or parser messages.
const remedies = {
  STORE: 'Verificare il deposito Git e i pin del validatore.',
  PARSER: 'Verificare il parser e la sua impronta approvata sul commit di base.',
  DATA: 'Verificare disponibilità e formato del registro sul commit di base.',
  METADATA: 'Verificare il frontmatter di ogni Markdown, inclusi tipo e la lista fonti.',
  REFERENCES: 'Verificare i riferimenti e i collegamenti consentiti. Non omettere fonti necessarie.',
  PROTECTED: 'Escludere fonti ed estratti dalle modifiche, rispettando il perimetro approvato.',
  SIZE: 'Verificare il limite del registro e la dimensione complessiva della proposta.',
  TIMEOUT: 'Verificare tempi del validatore e disponibilità del deposito Git.',
  OUTPUT_LIMIT: 'Controllare la dimensione della risposta del validatore.',
  INVALID_RESULT: 'Verificare formato, dimensione e impronta della risposta del validatore.',
  PROGRAM: 'Verificare installazione, permessi e impronta approvata del validatore.',
  PROCESS: 'Verificare il processo di validazione e la compatibilità del programma installato.',
} as const;
type Reason = keyof typeof remedies;
// Do not distinguish an unknown reference from a forbidden one to callers.
const reasons:Readonly<Record<number,Reason>> = {
  20:'STORE',21:'PARSER',22:'DATA',23:'METADATA',24:'REFERENCES',25:'REFERENCES',26:'PROTECTED',27:'SIZE',28:'TIMEOUT',
};

export function registryError(reason:Reason|number|null) {
  const key = typeof reason==='string' ? reason : reasons[reason??-1]??'PROCESS';
  const action = remedies[key]+' Rileggere lo stato e ripetere stage-changes sulla stessa revisione con la sequenza aggiornata.';
  return new RequestError('DOCUMENT_REGISTRY_'+key, ['METADATA','REFERENCES','PROTECTED','SIZE'].includes(key)?409:503,action);
}

export function registryFailure(error:unknown) {
  if(error instanceof RequestError){
    if(error.code==='CHANGESET_BYTE_LIMIT')return registryError('SIZE');
    if(error.code==='INVALID_VALIDATION_PROGRAM'||error.code==='DOCUMENT_VALIDATION_PROGRAM_CHANGED')return registryError('PROGRAM');
    const key=error.code.slice('DOCUMENT_REGISTRY_'.length);
    if(error.code.startsWith('DOCUMENT_REGISTRY_')&&Object.hasOwn(remedies,key))return registryError(key as Reason);
  }
  return registryError('PROCESS');
}
