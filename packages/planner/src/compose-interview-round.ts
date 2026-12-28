import type { Question } from './planning-interview.js';

export type OptionLabel = 'Recommended' | 'Standard practice' | 'Caution' | 'Not sure';
export interface RoundOption {
  readonly key: string;
  readonly label: OptionLabel;
  readonly text: string;
  readonly reason: string;
}
export interface RoundQuestion extends Question {
  readonly whyItMatters: string;
  readonly options: readonly RoundOption[];
}
export interface ComposedInterviewRound {
  readonly questions: readonly Question[];
  readonly optionMap: Readonly<Record<number, Readonly<Record<string, RoundOption>>>>;
  readonly body: string;
}

// Restrict untrusted prose to a single plain line. This also prevents Markdown,
// HTML, mentions, autolinks and injected command lines in the comment.
function prose(value: string): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.length > 500 ||
    !/^[\p{L}\p{M}\p{N} ,.!?'()-]+$/u.test(value) ||
    /\p{Default_Ignorable_Code_Point}/u.test(value) ||
    !/[\p{L}\p{N}]/u.test(value) ||
    /[\p{L}\p{M}\p{N}]\.[\p{L}\p{M}\p{N}]/u.test(value)
  )
    throw new Error('Expected safe single-line text');
  return value;
}

/** Compose caller-selected questions; the caller owns session and number allocation. */
export function composeInterviewRound(
  engagedSpecialists: readonly string[],
  input: readonly RoundQuestion[],
): ComposedInterviewRound {
  if (!Array.isArray(input) || input.length < 1 || input.length > 3)
    throw new Error('Expected one to three questions');
  const engaged = new Set(engagedSpecialists);
  const numbers = new Set<number>();
  const optionMap: Record<number, Readonly<Record<string, RoundOption>>> = {};
  const questions: Question[] = [];
  const sections: string[] = [];
  for (const item of input) {
    if (
      !Number.isInteger(item.number) ||
      item.number < 1 ||
      item.number > 999 ||
      numbers.has(item.number)
    )
      throw new Error('Expected unique question numbers from 1 to 999');
    numbers.add(item.number);
    const specialistId = prose(item.specialistId);
    if (!engaged.has(specialistId)) throw new Error('Question specialist is not engaged');
    const prompt = prose(item.prompt);
    const why = prose(item.whyItMatters);
    if (!Array.isArray(item.options) || item.options.length !== 4)
      throw new Error('Expected four options');
    const options: Record<string, RoundOption> = {};
    const labels = new Set<OptionLabel>();
    const lines: string[] = [];
    for (const option of item.options) {
      if (!/^[A-Z]$/u.test(option.key) || Object.hasOwn(options, option.key))
        throw new Error('Expected unique uppercase option keys');
      if (
        !['Recommended', 'Standard practice', 'Caution', 'Not sure'].includes(option.label) ||
        labels.has(option.label)
      )
        throw new Error('Expected each option label once');
      labels.add(option.label);
      const text = prose(option.text);
      const reason = prose(option.reason);
      if (option.label === 'Not sure' && text !== 'Not sure')
        throw new Error('Expected Not sure option');
      options[option.key] = Object.freeze({ key: option.key, label: option.label, text, reason });
      lines.push(`- ${item.number}${option.key}: ${text} (${option.label}) - ${reason}`);
    }
    optionMap[item.number] = Object.freeze(options);
    questions.push(Object.freeze({ number: item.number, specialistId, prompt }));
    sections.push(
      [
        `Question ${item.number} (${specialistId}): ${prompt}`,
        `Why it matters: ${why}`,
        ...lines,
      ].join('\n'),
    );
  }
  const example = input.map((item) => `${item.number}${item.options[0]!.key}`).join(' ');
  return Object.freeze({
    questions: Object.freeze(questions),
    optionMap: Object.freeze(optionMap),
    body: `${sections.join('\n\n')}\n\nReply with choices, for example: /answer ${example}`,
  });
}
