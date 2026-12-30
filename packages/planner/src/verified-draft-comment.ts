import type { assembleDraftRegister } from './assemble-draft-register.js';
import type { runDraftCorrectionReadback } from './draft-correction-readback.js';
import type { runDraftVerifierPass } from './draft-verifier-pass.js';

type DraftRegister = ReturnType<typeof assembleDraftRegister>;
type VerifierResult = Awaited<ReturnType<typeof runDraftVerifierPass>>;
type CorrectionReadback = Awaited<ReturnType<typeof runDraftCorrectionReadback>>;

export interface VerifiedDraftCommentInput {
  readonly register: DraftRegister;
  readonly verifierResult: VerifierResult;
  readonly readback: CorrectionReadback;
}

function safeText(value: unknown): string {
  if (typeof value !== 'string') throw new Error('invalid draft text');
  const normalized = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, ' ')
    .replace(/\p{Bidi_Control}/gu, (character) => `\\u${character.codePointAt(0)!.toString(16)}`)
    .trim();
  if (!normalized) throw new Error('invalid draft text');
  return normalized
    .replace(/@(?=[A-Za-z0-9_.-])/gu, '@\u200b')
    .replace(
      /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/gu,
      (character) => `&#${character.charCodeAt(0)};`,
    );
}

/** Render a safe draft comment only when the complete register matches verified readback. */
export function renderVerifiedDraftComment(input: VerifiedDraftCommentInput): string {
  const { register, verifierResult, readback } = input;
  if (!register || !verifierResult || !readback) throw new Error('missing verified draft input');
  if (
    verifierResult.status !== 'verified' ||
    !verifierResult.revision.publishable ||
    readback.status !== 'verified' ||
    readback.unresolvedKeys.length !== 0 ||
    readback.furtherRevisionRequired ||
    readback.secondPass.status !== 'verified' ||
    !readback.secondPass.revision.publishable ||
    verifierResult.version !== readback.version ||
    verifierResult.digest !== readback.digest ||
    readback.secondPass.version !== readback.version ||
    readback.secondPass.digest !== readback.digest
  ) {
    throw new Error('verified draft binding or status mismatch');
  }

  const verified = new Map(verifierResult.revision.requirements.map((item) => [item.key, item]));
  if (register.requirements.length !== verified.size)
    throw new Error('requirement coverage mismatch');
  const seen = new Set<string>();
  for (const item of register.requirements) {
    const match = verified.get(item.key);
    if (
      !match ||
      seen.has(item.key) ||
      match.description !== item.statement ||
      match.source !== item.source ||
      match.status !== item.status
    ) {
      throw new Error('register does not match verified requirements');
    }
    seen.add(item.key);
  }

  if (
    readback.secondPass.revision.requirements.length !==
      verifierResult.revision.requirements.length ||
    readback.secondPass.revision.requirements.some((item) => {
      const match = verified.get(item.key);
      return (
        !match ||
        match.description !== item.description ||
        match.source !== item.source ||
        match.status !== item.status
      );
    })
  ) {
    throw new Error('verifier result does not match correction readback');
  }

  const summary = safeText(register.summary);
  const assumptions = register.assumptions.map(safeText);
  const openQuestions = register.openQuestions.map(safeText);
  const requirements = register.requirements.map(
    (item) =>
      `- ${safeText(item.key)} — ${safeText(item.statement)}; source: ${safeText(item.source)}; status: ${safeText(item.status)}`,
  );
  const moved = readback.movedKeys.length ? readback.movedKeys.map(safeText).join(', ') : 'none';

  return [
    '## Verified draft',
    '',
    `Version: ${safeText(verifierResult.version)}`,
    `Digest: ${safeText(verifierResult.digest)}`,
    '',
    `Summary: ${summary}`,
    '',
    '### Requirements',
    requirements.length ? requirements.join('\n') : 'None.',
    '',
    '### Assumptions',
    assumptions.length ? assumptions.map((item) => `- ${item}`).join('\n') : 'None.',
    '',
    '### Open questions',
    openQuestions.length ? openQuestions.map((item) => `- ${item}`).join('\n') : 'None.',
    '',
    `Verifier result: ${safeText(verifierResult.status)}.`,
    `Moved to proposed: ${moved}.`,
  ].join('\n');
}
