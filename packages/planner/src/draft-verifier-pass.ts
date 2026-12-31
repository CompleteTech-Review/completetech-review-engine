import {
  reviseDraft,
  type DraftRequirement,
  type RequirementVerdict,
} from './draft-corrections.js';

export interface VerifierRequest {
  readonly version: string;
  readonly digest: string;
  readonly summary: string;
  readonly requirements: readonly DraftRequirement[];
  readonly answers: readonly Readonly<{ ref: string; text: string }>[];
}

export interface VerifierPassInput extends VerifierRequest {
  /** Trusted canonical model-vendor identities supplied by the integration. */
  readonly drafter: Readonly<{ vendor: string; tier: string }>;
  readonly verifier: Readonly<{ vendor: string; tier: string }>;
}

export interface VerifierResponse {
  readonly version: string;
  readonly digest: string;
  readonly verdicts: readonly RequirementVerdict[];
}

export async function runDraftVerifierPass(
  input: VerifierPassInput,
  verify: (request: VerifierRequest) => VerifierResponse | Promise<VerifierResponse>,
) {
  const canonical = (vendor: string) =>
    typeof vendor === 'string' && /^[a-z0-9]+(?:[-.][a-z0-9]+)*$/.test(vendor);
  if (
    !canonical(input.drafter.vendor) ||
    !canonical(input.verifier.vendor) ||
    input.drafter.vendor === input.verifier.vendor ||
    input.verifier.tier !== 'verifier'
  ) {
    throw new Error('independent canonical verifier vendor required');
  }
  if (
    typeof input.version !== 'string' ||
    !input.version.trim() ||
    typeof input.digest !== 'string' ||
    !input.digest.trim() ||
    typeof input.summary !== 'string'
  ) {
    throw new Error('invalid draft binding');
  }
  const keys = new Set<string>();
  const requirements = input.requirements.map((requirement) => {
    const snapshot = {
      key: requirement.key,
      description: requirement.description,
      source: requirement.source,
      status: requirement.status,
    };
    if (
      typeof snapshot.key !== 'string' ||
      !snapshot.key.trim() ||
      keys.has(snapshot.key) ||
      typeof snapshot.description !== 'string' ||
      typeof snapshot.source !== 'string' ||
      !['decided', 'proposed', 'assumption'].includes(snapshot.status)
    )
      throw new Error('invalid requirement');
    keys.add(snapshot.key);
    return Object.freeze(snapshot);
  });
  const refs = new Set<string>();
  const answers = input.answers.map((answer) => {
    const snapshot = { ref: answer.ref, text: answer.text };
    if (
      typeof snapshot.ref !== 'string' ||
      !snapshot.ref.trim() ||
      refs.has(snapshot.ref) ||
      typeof snapshot.text !== 'string'
    )
      throw new Error('invalid answer');
    refs.add(snapshot.ref);
    return Object.freeze(snapshot);
  });
  const request: VerifierRequest = Object.freeze({
    version: input.version,
    digest: input.digest,
    summary: input.summary,
    requirements: Object.freeze(requirements),
    answers: Object.freeze(answers),
  });
  const response = await verify(request);
  if (
    !response ||
    response.version !== request.version ||
    response.digest !== request.digest ||
    !Array.isArray(response.verdicts)
  ) {
    throw new Error('invalid or stale verifier response');
  }
  const revision = reviseDraft(
    request.requirements,
    request.answers.map((answer) => answer.ref),
    response.verdicts,
  );
  const status = revision.publishable ? 'verified' : 'pending';
  const unsupported = response.verdicts.filter(
    (verdict) => verdict.verdict === 'unsupported',
  ).length;
  const comment =
    status === 'verified'
      ? `Verified pass complete: ${request.requirements.length} requirements checked; ${unsupported} unsupported. Local revision check passed.`
      : `Pending corrections or verification: ${revision.movedKeys.length} moved to proposed; ${revision.unresolvedKeys.length} unresolved contradictions. A revised draft requires a complete verifier pass.`;
  return {
    version: request.version,
    digest: request.digest,
    revision,
    status,
    comment,
    // Keep the owned input snapshot so a later correction pass can prove it
    // checked the same interview answers, even if the caller mutates its input.
    answerSnapshot: request.answers,
  } as const;
}
