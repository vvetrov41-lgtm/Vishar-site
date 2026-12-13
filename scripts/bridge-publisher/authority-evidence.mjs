// Owner-controlled evidence composition. No new review protocol.
// review-attestation.mjs is the exact public verification module from
// Engineering #53, commit 655194ec80dc73a84ea0481da92a723567f88c1f,
// Git blob 3382e0091619dbe6fc418fc0aee183a942918162.
// Its source is still a draft dependency. No independently enrolled signer
// or live service is implied by importing it.
import {isDeepStrictEqual as equal} from 'node:util';
import {observeSource} from './observe-source.mjs';
import {createGitHubEvidenceReader} from './github-evidence.mjs';
import {reviewAttestationPolicyDigest,verifyIndependentAttestation} from './review-attestation.mjs';

const hex=(v,n)=>typeof v==='string'&&v.length===n&&/^[a-f0-9]+$/.test(v);

// The binding is an owner-controlled internal service; never forward a
// claimant-supplied policy, review snapshot, source plan or API credential.
// The trusted registry digest is independently pinned at enrollment.
// A GitHub review record alone, or an unsigned 'approved' flag, cannot pass.
export function createVerifiedAuthorityReader({enrollment,readEvidence,fetchImpl=fetch,clock=Date.now}){
 const cfg=structuredClone(enrollment);
 if(!cfg||cfg.active!==true||cfg.route!=='bridge-artifact-publisher-v1'||
    cfg.bucket!=='vishar-release-artifacts'||!hex(cfg.reviewPolicySha256,64)||
    !hex(cfg.issuerKeySha256,64)||!hex(cfg.accountId,32)||
    typeof cfg.sourceRepository!=='string'||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cfg.sourceRepository)||
    typeof cfg.sourceRepositoryId!=='string'||!/^[1-9][0-9]{0,15}$/.test(cfg.sourceRepositoryId)||
    !Number.isSafeInteger(cfg.epoch)||cfg.epoch<1||
    typeof readEvidence!=='function'||typeof fetchImpl!=='function'||typeof clock!=='function')
  throw Error('independent evidence enrollment unavailable');
 return async request=>{
  if(!request||!hex(request.permitDigest,64)||!hex(request.nonce,64)||
     !['before_claim','before_archive'].includes(request.phase))throw Error('invalid evidence request');
  const start=clock();
  if(!Number.isSafeInteger(start)||start<1)throw Error('authority clock');
  // readEvidence is a trusted port, not the worker's public request body.
  // It returns current route/issuer context, a short-lived read-only GitHub
  // App installation token, and the independently verified session snapshot.
  const e=structuredClone(await readEvidence(structuredClone(request)));
  if(!e||!e.context||!e.sourcePlan||!e.reviewSnapshot||!e.reviewEnvelope||
     e.permitDigest!==request.permitDigest||e.phase!==request.phase||e.nonce!==request.nonce||
     e.epoch!==cfg.epoch||!Number.isSafeInteger(e.observedAt)||
     e.observedAt<start-5000||e.context.accountId!==cfg.accountId||
     e.context.issuerKeySha256!==cfg.issuerKeySha256||e.context.bucket!==cfg.bucket||
     e.context.route!==cfg.route||e.context.routeActive!==true)
    throw Error('current route or evidence unavailable');
  const p=e.sourcePlan,s=e.reviewSnapshot;
  if(p.repository!==cfg.sourceRepository||p.repoId!==cfg.sourceRepositoryId||
     reviewAttestationPolicyDigest(e.reviewPolicy)!==cfg.reviewPolicySha256||
     s.policySha256!==cfg.reviewPolicySha256||
     String(s.repositoryId)!==p.repoId||s.repository!==p.repository||
     String(s.pullRequest)!==p.pr||s.head!==p.reviewHead||s.base!==p.reviewBase||
     s.baseRef!=='main')throw Error('review scope mismatch');
  const read=createGitHubEvidenceReader({plan:p,repository:p.repository,installationToken:e.installationToken,fetchImpl});
  const source=await observeSource(p,read);
  if(source.status!=='source_records_match'||!equal(source.source,e.context.source))
    throw Error('source evidence changed');
  const end=clock();
  if(!Number.isSafeInteger(end)||end<start||e.observedAt>end||end-e.observedAt>30000)
    throw Error('stale evidence');
  const verdict=verifyIndependentAttestation(e.reviewEnvelope,s,e.reviewPolicy,Math.floor(end/1000));
  if(verdict.status!=='verified'||verdict.verdict!=='approve')
    throw Error('independent signed review unavailable');
  // The producer/issuer and privacy/budget evidence still belongs to the
  // independently controlled upstream. Do not manufacture these flags here.
  if(e.context.providerEvidenceVerified!==true||e.context.independentIssuerVerified!==true||
     e.context.privacyVerified!==true||e.context.budgetVerified!==true)
    throw Error('upstream provider or issuer evidence unavailable');
  return {permitDigest:request.permitDigest,phase:request.phase,nonce:request.nonce,
   epoch:cfg.epoch,observedAt:end,context:e.context};
 };
}
