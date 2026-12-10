import { RequestError,type RequestRow } from './contract.js';

export const DELIVERY_EVIDENCE_HINT='Read office_request read for this request. Copy EVERY string in criteria verbatim as an own key of arguments.evidence (JSON object, not array/text). Each value must be a nonempty string, at most 2000 characters, describing verified evidence. No extra keys. Read deliveryContract.example; replace its evidence placeholders with your findings. Re-read sequence before retry.';
export const EXAMPLE_EVIDENCE_PLACEHOLDER='REPLACE with your verified file/SHA/target-receipt findings for THIS criterion.';
/** A tool contract only: never part of policyHash or persisted policy revisions. */
export const DELIVERY_EVIDENCE_CONTRACT={type:'object',keys:'Exactly the strings returned in this request.criteria, unchanged; no missing or extra keys.',values:'Nonempty verified evidence strings, <=2000 characters each. No nested objects or arrays.',source:'office_request read → criteria',instructions:DELIVERY_EVIDENCE_HINT};
export function deliveryEvidence(value:unknown,criteria:readonly string[]):Record<string,string>{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new RequestError('INVALID_OBJECT',400,DELIVERY_EVIDENCE_HINT);
  const record=value as Record<string,unknown>;
  if(Object.values(record).some(v=>typeof v!=='string'||!v.trim()||v.length>2000||v===EXAMPLE_EVIDENCE_PLACEHOLDER))throw new RequestError('INVALID_EVIDENCE',400,DELIVERY_EVIDENCE_HINT);
  if(!criteria.length||criteria.some(c=>!Object.hasOwn(record,c))||Object.keys(record).some(c=>!criteria.includes(c)))
    throw new RequestError('CRITERIA_NOT_ATTESTED',409,DELIVERY_EVIDENCE_HINT);
  return record as Record<string,string>;
}
export function deliveryContract(row:RequestRow){
  return {...DELIVERY_EVIDENCE_CONTRACT,criteria:[...row.criteria],alreadyAttested:!!row.delivery,requiresEvidenceReplacement:!row.delivery,
    next:row.delivery?'complete':'deliver',example:row.delivery?{operation:'complete',request:row.id,sequence:row.sequence,arguments:{}}:
      {operation:'deliver',request:row.id,sequence:row.sequence,arguments:{evidence:Object.fromEntries(row.criteria.map(c=>[c,EXAMPLE_EVIDENCE_PLACEHOLDER]))}},
    afterDelivery:'Re-read this same request for its new sequence, then complete with arguments:{}. Never repeat merge or publish. Existing delivery evidence is immutable; do not attest it again.'};
}
