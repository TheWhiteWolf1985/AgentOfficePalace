import { check, text,fields, LIMITS, type Policy, type OfficeBinding } from './contract.js';
import { canonical, fingerprint } from './security.js';
import { documentation } from './changes.js';
import { validateIssueLabels } from './phase-labels.js';

export function policyHash(policy: Policy) { return fingerprint(canonical(policy)); }
export function approvedPolicy(binding: OfficeBinding) {
  const p = binding.policy;
  fields(p as unknown as Record<string,unknown>,['id','revision','guidance','approved','required','publication','documentation','issueLabels']);
  check(binding.provider === 'forgejo' && Number.isSafeInteger(binding.repositoryId) && binding.repositoryId > 0, 'BINDING_UNSUPPORTED', 409);
  text(p.id, 100);
  check(typeof p.guidance === 'string', 'INVALID_POLICY_GUIDANCE', 409);
  check(Buffer.byteLength(p.guidance, 'utf8') <= LIMITS.policyBytes, 'POLICY_GUIDANCE_LIMIT', 409);
  check(Buffer.from(p.guidance, 'utf8').toString('utf8') === p.guidance, 'INVALID_POLICY_GUIDANCE', 409);
  // Validate without trimming or rewriting the approved source. Policy capacity is
  // independent of request text and artifact limits.
  text(p.guidance, LIMITS.policyBytes);
  check(p.approved === true && Number.isSafeInteger(p.revision) && p.revision > 0 &&
    canonical(p.required) === canonical(['analysis', 'editing']) && ['tracker-default-branch','verified-git-target'].includes(p.publication), 'POLICY_UNSUPPORTED', 409);
  if(p.publication==='verified-git-target')documentation(binding);
  else check(p.documentation===undefined,'POLICY_UNSUPPORTED',409);
  if(p.issueLabels!==undefined){
    check(p.issueLabels&&p.publication==='verified-git-target','INVALID_TRACKER_PHASE_POLICY',409);
    validateIssueLabels(p.issueLabels);
  }
  return { ...p, hash: policyHash(p), obligations: [
    { id: 'chief-intake', enforcement: 'automatic' },
    { id: 'analysis', enforcement: 'authorized-attestation' },
    { id: 'editing', enforcement: 'authorized-attestation' },
    ...(p.documentation?[{id:'writing',enforcement:'authorized-attestation'},{id:'editor-pr-author',enforcement:'automatic'},{id:'distinct-chief-sha-approval',enforcement:'automatic'}]:[]),
    { id: 'reject-close-and-rework', enforcement: 'automatic' },
    { id: 'publication', enforcement: p.documentation?'automatic-physical-target-check':'automatic-artifact-check' },
    { id: 'semantic-quality', enforcement: 'authorized-attestation' },
    ...(p.issueLabels?[{id:'tracker-phase-labels',enforcement:'automatic-projection'}]:[]),
    ...(p.documentation?.validation?[{id:'document-validation',enforcement:'automatic-pinned-checkers'}]:[]),
  ] };
}
/** Synthetic pilot data, explicitly installed only by a test/provisioning caller. No personal rules. */
export function documentationPolicy(): Policy {
  return { id: 'synthetic-documentation', revision: 1, approved: true, required: ['analysis','editing'],
    publication: 'tracker-default-branch', guidance: 'The configured chief receives and coordinates each request. Preserve the issue. ' +
      'Authorized analysts and editors attest the exact request, policy and artifact revision before a final PR. ' +
      'Close a rejected PR; rework the same issue and renew the gates before a new PR. ' +
      'The chief verifies publication and evidence for every agreed criterion. A finished turn is not a delivery.' };
}
