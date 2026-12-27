import type { PlanningSession } from './planning-interview.js';

const answerLimit = 2000;
const factLimit = 512;
const reasonLimit = 2000;
const engagementLimit = 50;

// Encode punctuation as HTML entities so neither Markdown nor GitHub mentions are active.
function plainText(value: string): string {
  return (
    value
      // Control characters must not create Markdown structure.
      // eslint-disable-next-line no-control-regex
      .replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, ' ')
      .trim()
      .replace(
        /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/gu,
        (character) => `&#${character.charCodeAt(0)};`,
      )
  );
}

function answer(value: unknown): string {
  if (typeof value !== 'string') return 'Not provided.';
  let prefix = value.slice(0, answerLimit);
  // Do not split a Unicode surrogate pair at the limit.
  if (prefix.length === answerLimit && /[\uD800-\uDBFF]/u.test(prefix.at(-1) ?? '')) {
    prefix = prefix.slice(0, -1);
  }
  const result = plainText(prefix);
  if (!result) return 'Not provided.';
  return value.length > prefix.length ? `${result}… [truncated]` : result;
}

function fact(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length > limit || !plainText(value)) {
    throw new Error('Invalid session opening fact');
  }
  return plainText(value);
}

/** Render caller-supplied form answers and an existing session without side effects. */
export function renderSessionOpeningComment(answers: unknown, session: PlanningSession): string {
  if (
    !session ||
    !Number.isSafeInteger(session.roundLimit) ||
    session.roundLimit < 1 ||
    !Array.isArray(session.engagements) ||
    session.engagements.length > engagementLimit
  ) {
    throw new Error('Invalid planning session');
  }
  const key = fact(session.sessionKey, factLimit);
  const fields =
    answers !== null && typeof answers === 'object' && !Array.isArray(answers)
      ? (answers as Record<string, unknown>)
      : {};
  const specialists = session.engagements.map((engagement) => {
    if (!engagement) throw new Error('Invalid specialist engagement');
    return `- ${fact(engagement.specialistId, factLimit)}: ${fact(engagement.reason, reasonLimit)}`;
  });
  return [
    '## Planning session started',
    `**Session key:** ${key}\n**Round limit:** ${session.roundLimit}`,
    `**What to build:** ${answer(fields['what-to-build'])}`,
    `**Intended users:** ${answer(fields['intended-users'])}`,
    `**Already decided:** ${answer(fields['existing-decisions'])}`,
    `**Engaged specialists:**\n${specialists.length ? specialists.join('\n') : 'None yet.'}`,
  ].join('\n\n');
}
