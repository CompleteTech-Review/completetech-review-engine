import type { DraftRequirement } from './draft-corrections.js';
import {
  runDraftVerifierPass,
  type VerifierPassInput,
  type VerifierRequest,
  type VerifierResponse,
} from './draft-verifier-pass.js';

export type DraftVerifierPassResult = Awaited<ReturnType<typeof runDraftVerifierPass>>;

const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const VALID_STATUSES = new Set(['decided', 'proposed', 'assumption']);

function isNonBlankString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function snapshotRequirement(raw: DraftRequirement): DraftRequirement {
  const snapshot: DraftRequirement = {
    key: raw.key,
    description: raw.description,
    source: raw.source,
    status: raw.status,
  };
  if (
    !isNonBlankString(snapshot.key) ||
    typeof snapshot.description !== 'string' ||
    typeof snapshot.source !== 'string' ||
    !VALID_STATUSES.has(snapshot.status)
  ) {
    throw new Error('invalid requirement');
  }
  return Object.freeze(snapshot);
}

function snapshotRequirements(items: readonly DraftRequirement[]): readonly DraftRequirement[] {
  if (!Array.isArray(items)) throw new Error('invalid requirements');
  const seen = new Set<string>();
  const out = items.map((item) => {
    const req = snapshotRequirement(item);
    if (seen.has(req.key)) throw new Error('duplicate requirement key');
    seen.add(req.key);
    return req;
  });
  return Object.freeze(out);
}

function snapshotAnswers(
  items: readonly Readonly<{ ref: string; text: string }>[],
): readonly Readonly<{ ref: string; text: string }>[] {
  if (!Array.isArray(items)) throw new Error('invalid answers');
  const seen = new Set<string>();
  const out = items.map((item) => {
    const snapshot = { ref: item.ref, text: item.text };
    if (!isNonBlankString(snapshot.ref) || typeof snapshot.text !== 'string') {
      throw new Error('invalid answer');
    }
    if (seen.has(snapshot.ref)) throw new Error('duplicate answer ref');
    seen.add(snapshot.ref);
    return Object.freeze(snapshot);
  });
  return Object.freeze(out);
}

function validateKeyList(value: unknown): readonly string[] {
  if (!Array.isArray(value)) throw new Error('invalid revision key list');
  for (const item of value) {
    if (!isNonBlankString(item)) throw new Error('invalid revision key');
  }
  return value;
}

function uniqueSorted(first: readonly string[], second: readonly string[]): readonly string[] {
  return Object.freeze([...new Set([...first, ...second])].sort());
}

function formatRefs(keys: readonly string[]): string {
  const safe: string[] = [];
  let omitted = 0;
  for (const key of keys) {
    if (SAFE_KEY.test(key)) safe.push(key);
    else omitted++;
  }
  if (safe.length === 0 && omitted === 0) return 'none';
  if (omitted === 0) return safe.join(', ');
  const suffix = `${omitted} reference${omitted === 1 ? '' : 's'} omitted`;
  return safe.length === 0 ? suffix : `${safe.join(', ')} (${suffix})`;
}

/**
 * Check a caller-supplied revised draft against the first pass revision, run a
 * second offline verifier pass, and return a read-only summary that preserves
 * moved requirement keys and keeps unresolved contradictions or further
 * revisions visibly pending.
 */
export async function runDraftCorrectionReadback(
  firstPass: DraftVerifierPassResult,
  revisedDraft: VerifierPassInput,
  verify: (request: VerifierRequest) => VerifierResponse | Promise<VerifierResponse>,
) {
  if (
    !firstPass ||
    !isNonBlankString(firstPass.version) ||
    !isNonBlankString(firstPass.digest) ||
    !firstPass.revision
  ) {
    throw new Error('invalid first pass result');
  }
  if (
    !revisedDraft ||
    !isNonBlankString(revisedDraft.version) ||
    !isNonBlankString(revisedDraft.digest) ||
    typeof revisedDraft.summary !== 'string'
  ) {
    throw new Error('invalid revised draft binding');
  }
  if (revisedDraft.version === firstPass.version || revisedDraft.digest === firstPass.digest) {
    throw new Error('revised draft must not reuse first pass binding');
  }

  const expectedRequirements = snapshotRequirements(firstPass.revision.requirements);
  const firstMovedKeys = validateKeyList(firstPass.revision.movedKeys);
  const firstUnresolvedKeys = validateKeyList(firstPass.revision.unresolvedKeys);

  const actualRequirements = snapshotRequirements(revisedDraft.requirements);
  const answers = snapshotAnswers(revisedDraft.answers);
  const answerRefs = new Set(answers.map((answer) => answer.ref));

  const initialAnswers = snapshotAnswers(firstPass.answerSnapshot);
  if (
    answers.length !== initialAnswers.length ||
    initialAnswers.some((initial) =>
      answers.every((answer) => answer.ref !== initial.ref || answer.text !== initial.text),
    )
  ) {
    throw new Error('revised draft answers do not match first pass');
  }

  if (actualRequirements.length !== expectedRequirements.length) {
    throw new Error('revised draft requirements do not match first revision');
  }
  const actualByKey = new Map(actualRequirements.map((req) => [req.key, req]));
  for (const expected of expectedRequirements) {
    const actual = actualByKey.get(expected.key);
    if (
      !actual ||
      actual.description !== expected.description ||
      actual.source !== expected.source ||
      actual.status !== expected.status
    ) {
      throw new Error('revised draft requirements do not match first revision');
    }
    if (!answerRefs.has(actual.source)) {
      throw new Error('requirement source does not refer to a supplied answer');
    }
  }

  const secondPass = await runDraftVerifierPass(
    {
      version: revisedDraft.version,
      digest: revisedDraft.digest,
      summary: revisedDraft.summary,
      requirements: actualRequirements,
      answers,
      drafter: revisedDraft.drafter,
      verifier: revisedDraft.verifier,
    },
    verify,
  );

  const movedKeys = uniqueSorted(firstMovedKeys, secondPass.revision.movedKeys);
  const unresolvedKeys = uniqueSorted(firstUnresolvedKeys, secondPass.revision.unresolvedKeys);
  const furtherRevisionRequired = secondPass.revision.requiresVerification;
  const status =
    unresolvedKeys.length === 0 && !furtherRevisionRequired && secondPass.status === 'verified'
      ? 'verified'
      : 'pending';

  const comment = [
    `Draft correction readback: ${status}.`,
    `Moved to proposed: ${formatRefs(movedKeys)}.`,
    `Unresolved contradictions: ${formatRefs(unresolvedKeys)}.`,
    `Further revision required: ${furtherRevisionRequired ? 'yes' : 'no'}.`,
  ].join('\n');

  return Object.freeze({
    firstVersion: firstPass.version,
    firstDigest: firstPass.digest,
    version: secondPass.version,
    digest: secondPass.digest,
    status,
    movedKeys,
    unresolvedKeys,
    furtherRevisionRequired,
    secondPass,
    comment,
  });
}
