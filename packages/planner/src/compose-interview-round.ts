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

const optionLabels: readonly OptionLabel[] = [
  'Recommended',
  'Standard practice',
  'Caution',
  'Not sure',
];

/** Compose caller-selected questions; the caller owns session and number allocation. */
export function composeInterviewRound(
  engagedSpecialists: readonly string[],
  input: readonly RoundQuestion[],
): ComposedInterviewRound {
  if (!Array.isArray(input)) throw new Error('Expected one to three questions');
  const questionCount = input.length;
  if (questionCount < 1 || questionCount > 3) throw new Error('Expected one to three questions');
  const engaged = new Set(engagedSpecialists);
  const numbers = new Set<number>();
  const optionMap: Record<number, Readonly<Record<string, RoundOption>>> = {};
  const questions: Question[] = [];
  const sections: string[] = [];
  const exampleChoices: string[] = [];
  for (let index = 0; index < questionCount; index += 1) {
    if (!Object.hasOwn(input, index)) throw new Error('Expected one to three questions');
    const item = input[index];
    if (!item || typeof item !== 'object')
      throw new Error('Expected unique question numbers from 1 to 999');
    const number = item.number;
    if (!Number.isInteger(number) || number < 1 || number > 999 || numbers.has(number))
      throw new Error('Expected unique question numbers from 1 to 999');
    numbers.add(number);
    const specialistId = prose(item.specialistId);
    if (!engaged.has(specialistId)) throw new Error('Question specialist is not engaged');
    const prompt = prose(item.prompt);
    const why = prose(item.whyItMatters);
    const rawOptions = item.options;
    if (!Array.isArray(rawOptions) || rawOptions.length !== 4)
      throw new Error('Expected four options');
    const options: Record<string, RoundOption> = {};
    const labels = new Set<OptionLabel>();
    const lines: string[] = [];
    for (let optionIndex = 0; optionIndex < 4; optionIndex += 1) {
      if (!Object.hasOwn(rawOptions, optionIndex)) throw new Error('Expected four options');
      const option = rawOptions[optionIndex];
      if (!option || typeof option !== 'object')
        throw new Error('Expected unique uppercase option keys');
      const key = option.key;
      if (typeof key !== 'string' || !/^[A-Z]$/u.test(key) || Object.hasOwn(options, key))
        throw new Error('Expected unique uppercase option keys');
      const label = option.label;
      if (!optionLabels.includes(label) || labels.has(label))
        throw new Error('Expected each option label once');
      labels.add(label);
      const text = prose(option.text);
      const reason = prose(option.reason);
      if (label === 'Not sure' && text !== 'Not sure') throw new Error('Expected Not sure option');
      options[key] = Object.freeze({ key, label, text, reason });
      lines.push(`- ${number}${key}: ${text} (${label}) - ${reason}`);
      if (optionIndex === 0) exampleChoices.push(`${number}${key}`);
    }
    optionMap[number] = Object.freeze(options);
    questions.push(Object.freeze({ number, specialistId, prompt }));
    sections.push(
      [`Question ${number} (${specialistId}): ${prompt}`, `Why it matters: ${why}`, ...lines].join(
        '\n',
      ),
    );
  }
  const example = exampleChoices.join(' ');
  return Object.freeze({
    questions: Object.freeze(questions),
    optionMap: Object.freeze(optionMap),
    body: `${sections.join('\n\n')}\n\nReply with choices, for example: /answer ${example}`,
  });
}
