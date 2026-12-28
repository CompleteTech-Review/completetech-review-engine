import type { PlanningSession } from './planning-interview.js';

const answerLimit = 2000;
const factLimit = 512;
const reasonLimit = 2000;
const engagementLimit = 50;

// Break GitHub mention, issue and commit-SHA reference patterns in decoded display text.
function neutralizeReferences(value: string): string {
  return value
    .replace(/\b[0-9a-f]{7,40}\b/gi, (match) => match.match(/.{1,6}/g)!.join('\u200B'))
    .replace(/#(?=\d)/g, '#\u200B')
    .replace(/\bGH-(?=\d)/gi, (match) => `${match}\u200B`)
    .replace(/@(?=[A-Za-z0-9_.-])/g, '@\u200B');
}

// Encode ASCII punctuation as HTML entities so user text cannot supply Markdown or HTML.
function encodeDisplayText(value: string): string {
  return neutralizeReferences(value).replace(
    /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]/gu,
    (character) => `&#${character.charCodeAt(0)};`,
  );
}

function plainText(value: string): string {
  const normalized = value
    // Control characters must not create Markdown structure.
    // eslint-disable-next-line no-control-regex
    .replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, ' ')
    .trim();
  if (!hasVisibleContent(normalized, 0)) return '';
  return encodeDisplayText(normalized.replace(/\p{Bidi_Control}/gu, escapeCharacter));
}

function hasVisibleContent(value: string, startIndex: number): boolean {
  // eslint-disable-next-line no-control-regex
  const visible = /[^\s\u0000-\u001f\u007f-\u009f\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
  visible.lastIndex = startIndex;
  return visible.test(value);
}

function escapeCharacter(character: string): string {
  if (character === '\\') return '\\\\';
  const codePoint = character.codePointAt(0)!;
  return codePoint <= 0xffff
    ? `\\u${codePoint.toString(16).padStart(4, '0')}`
    : `\\u{${codePoint.toString(16)}}`;
}

// Escape lone surrogates before UTF-8 encoding can replace them with U+FFFD.
// Unicode mode keeps valid surrogate pairs intact.
function escapeIdentifier(value: string): string {
  if (value !== value.normalize('NFC')) {
    return Array.from(value, escapeCharacter).join('');
  }
  return value.replace(
    // eslint-disable-next-line no-control-regex
    /[\\\s\u0000-\u001f\u007f-\u009f\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/gu,
    escapeCharacter,
  );
}

function identifier(value: unknown, limit: number): string {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    // eslint-disable-next-line no-control-regex
    value.replace(/[\s\u0000-\u001f\u007f-\u009f\p{Cf}\p{Default_Ignorable_Code_Point}]+/gu, '')
      .length === 0
  ) {
    throw new Error('Invalid session opening fact');
  }
  return encodeDisplayText(escapeIdentifier(value));
}

function reasonFact(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length > limit) {
    throw new Error('Invalid session opening fact');
  }
  const rendered = plainText(value);
  if (!rendered) {
    throw new Error('Invalid session opening fact');
  }
  return rendered;
}

function answer(value: unknown): string {
  if (typeof value !== 'string') return 'Not provided.';
  let prefix = value.slice(0, answerLimit);
  // Do not split a Unicode surrogate pair at the limit.
  if (
    value.length > answerLimit &&
    /[\uD800-\uDBFF]/.test(prefix.at(-1) ?? '') &&
    /[\uDC00-\uDFFF]/.test(value.charAt(answerLimit))
  ) {
    prefix = prefix.slice(0, -1);
  }
  const result = plainText(prefix);
  if (!result) {
    return value.length > prefix.length && hasVisibleContent(value, prefix.length)
      ? '… [truncated]'
      : 'Not provided.';
  }
  return value.length > prefix.length ? `${result}… [truncated]` : result;
}

/** Render caller-supplied form answers and an existing session without side effects. */
export function renderSessionOpeningComment(answers: unknown, session: PlanningSession): string {
  if (
    !session ||
    typeof session !== 'object' ||
    !Number.isSafeInteger(session.roundLimit) ||
    session.roundLimit < 1 ||
    !Array.isArray(session.engagements) ||
    session.engagements.length > engagementLimit
  ) {
    throw new Error('Invalid planning session');
  }
  const key = identifier(session.sessionKey, factLimit);
  const fields =
    answers !== null && typeof answers === 'object' && !Array.isArray(answers)
      ? (answers as Record<string, unknown>)
      : {};
  const specialists: string[] = [];
  for (let index = 0; index < session.engagements.length; index++) {
    const engagement = session.engagements[index];
    if (!engagement || typeof engagement !== 'object') {
      throw new Error('Invalid specialist engagement');
    }
    specialists.push(
      `- ${identifier(engagement.specialistId, factLimit)}: ${reasonFact(engagement.reason, reasonLimit)}`,
    );
  }
  const field = (name: string): unknown => (Object.hasOwn(fields, name) ? fields[name] : undefined);
  return [
    '## Planning session started',
    `**Session key:** ${key}\n**Round limit:** ${neutralizeReferences(String(session.roundLimit))}`,
    `**What to build:** ${answer(field('what-to-build'))}`,
    `**Intended users:** ${answer(field('intended-users'))}`,
    `**Already decided:** ${answer(field('existing-decisions'))}`,
    `**Engaged specialists:**\n${specialists.length ? specialists.join('\n') : 'None yet.'}`,
  ].join('\n\n');
}
