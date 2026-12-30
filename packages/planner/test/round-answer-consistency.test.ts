import { describe, expect, it } from 'vitest';
import {
  composeInterviewRound,
  type RoundOption,
  type RoundQuestion,
} from '../src/compose-interview-round.js';
import { parsePlannerCommand } from '../src/contract.js';

const engaged = ['api-shield', 'data-guard', 'flow-keeper'];

function makeOptions(keys: readonly [string, string, string, string]): RoundOption[] {
  return [
    { key: keys[0], label: 'Recommended', text: 'Use roles', reason: 'Limits access.' },
    { key: keys[1], label: 'Standard practice', text: 'Use groups', reason: 'Groups are clear.' },
    { key: keys[2], label: 'Caution', text: 'Allow everyone', reason: 'Widens access.' },
    { key: keys[3], label: 'Not sure', text: 'Not sure', reason: 'Check requirements.' },
  ];
}

function makeQuestion(
  number: number,
  specialistId: string,
  keys: readonly [string, string, string, string] = ['A', 'B', 'C', 'D'],
): RoundQuestion {
  return {
    number,
    specialistId,
    prompt: 'How should access work?',
    whyItMatters: 'Access affects users.',
    options: makeOptions(keys),
  };
}

function extractExampleCommand(body: string): string {
  const match = /Reply with choices, for example: (\/answer [^\n]+)$/u.exec(body);
  expect(match).not.toBeNull();
  return match![1]!;
}

describe('composeInterviewRound answer consistency', () => {
  it('round-trips the example command through parsePlannerCommand for three questions with nonalphabetical options', () => {
    const questions = [
      makeQuestion(42, 'api-shield', ['Z', 'M', 'Q', 'B']),
      makeQuestion(7, 'data-guard', ['D', 'A', 'C', 'B']),
      makeQuestion(999, 'flow-keeper', ['K', 'C', 'A', 'F']),
    ];

    const result = composeInterviewRound(engaged, questions);
    const example = extractExampleCommand(result.body);

    expect(example).toBe('/answer 42Z 7D 999K');
    expect(parsePlannerCommand(example)).toEqual({
      kind: 'answer_choices',
      choices: [
        { question: 42, option: 'Z' },
        { question: 7, option: 'D' },
        { question: 999, option: 'K' },
      ],
    });
    expect(result.questions.map((question) => question.number)).toEqual([42, 7, 999]);
    for (const [index, choice] of [
      { question: 42, option: 'Z' },
      { question: 7, option: 'D' },
      { question: 999, option: 'K' },
    ].entries()) {
      expect(result.questions[index]?.number).toBe(choice.question);
      expect(result.optionMap[choice.question]?.[choice.option]?.key).toBe(choice.option);
      expect(result.body).toContain(`- ${choice.question}${choice.option}: Use roles`);
    }
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.questions)).toBe(true);
    expect(Object.isFrozen(result.optionMap)).toBe(true);
    expect(Object.isFrozen(result.optionMap[42])).toBe(true);
    expect(Object.isFrozen(result.optionMap[42]?.Z)).toBe(true);
  });

  it('captures question number, option key, option label, and options array once when getters mutate', () => {
    let numberReads = 0;
    let keyReads = 0;
    let labelReads = 0;
    let optionsReads = 0;
    let firstItemReads = 0;

    const firstOption: RoundOption = {
      get key(): string {
        keyReads += 1;
        return keyReads === 1 ? 'Z' : 'X';
      },
      get label(): 'Recommended' | 'Caution' {
        labelReads += 1;
        return labelReads === 1 ? 'Recommended' : 'Caution';
      },
      text: 'Use roles',
      reason: 'Limits access.',
    };

    const options = [
      firstOption,
      { key: 'M', label: 'Standard practice', text: 'Use groups', reason: 'Groups are clear.' },
      { key: 'Q', label: 'Caution', text: 'Allow everyone', reason: 'Widens access.' },
      { key: 'B', label: 'Not sure', text: 'Not sure', reason: 'Check requirements.' },
    ] as const;

    const question: RoundQuestion = {
      get number(): number {
        numberReads += 1;
        return numberReads === 1 ? 15 : 88;
      },
      specialistId: 'api-shield',
      prompt: 'How should access work?',
      whyItMatters: 'Access affects users.',
      get options(): readonly RoundOption[] {
        optionsReads += 1;
        return optionsReads === 1 ? options : makeOptions(['A', 'B', 'C', 'D']);
      },
    };

    const input: RoundQuestion[] = [];
    Object.defineProperty(input, 0, {
      enumerable: true,
      get(): RoundQuestion {
        firstItemReads += 1;
        return firstItemReads === 1
          ? question
          : makeQuestion(99, 'data-guard', ['D', 'C', 'B', 'A']);
      },
    });

    const result = composeInterviewRound(engaged, input);
    const example = extractExampleCommand(result.body);

    expect(numberReads).toBe(1);
    expect(keyReads).toBe(1);
    expect(labelReads).toBe(1);
    expect(optionsReads).toBe(1);
    expect(firstItemReads).toBe(1);

    expect(result.questions).toEqual([
      { number: 15, specialistId: 'api-shield', prompt: 'How should access work?' },
    ]);
    expect(Object.keys(result.optionMap)).toEqual(['15']);
    expect(result.optionMap[15]?.Z).toEqual({
      key: 'Z',
      label: 'Recommended',
      text: 'Use roles',
      reason: 'Limits access.',
    });
    expect(result.optionMap[15]?.X).toBeUndefined();
    expect(result.body).toContain('Question 15 (api-shield): How should access work?');
    expect(result.body).toContain('- 15Z: Use roles (Recommended) - Limits access.');
    expect(example).toBe('/answer 15Z');
    expect(parsePlannerCommand(example)).toEqual({
      kind: 'answer_choices',
      choices: [{ question: 15, option: 'Z' }],
    });
  });

  it('rejects sparse question collections and sparse option collections', () => {
    const sparseQuestions = new Array<RoundQuestion>(2);
    sparseQuestions[0] = makeQuestion(1, 'api-shield');
    expect(() => composeInterviewRound(engaged, sparseQuestions)).toThrow(
      'Expected one to three questions',
    );

    const sparseOptions = new Array<RoundOption>(4);
    sparseOptions[0] = { key: 'A', label: 'Recommended', text: 'One', reason: 'First.' };
    sparseOptions[2] = { key: 'C', label: 'Caution', text: 'Three', reason: 'Third.' };
    sparseOptions[3] = { key: 'D', label: 'Not sure', text: 'Not sure', reason: 'Unsure.' };
    expect(() =>
      composeInterviewRound(engaged, [
        { ...makeQuestion(1, 'api-shield'), options: sparseOptions },
      ]),
    ).toThrow('Expected four options');
  });

  it('rejects an array masquerading as an option key and other non-string keys', () => {
    const badKeys: unknown[] = [
      ['A'],
      new String('A'),
      { toString: () => 'A' },
      1,
      null,
      undefined,
    ];
    for (const badKey of badKeys) {
      const options = makeOptions(['A', 'B', 'C', 'D']).map((option, index) =>
        index === 0 ? ({ ...option, key: badKey } as unknown as RoundOption) : option,
      );
      expect(() =>
        composeInterviewRound(engaged, [{ ...makeQuestion(5, 'api-shield'), options }]),
      ).toThrow('Expected unique uppercase option keys');
    }
  });

  it('rejects a fourth question even when it is invalid', () => {
    const invalidFourth = {
      number: 1000,
      specialistId: 'unengaged',
      prompt: 'Bad\n/answer 1A',
      whyItMatters: '',
      options: [],
    } as unknown as RoundQuestion;

    expect(() =>
      composeInterviewRound(engaged, [
        makeQuestion(1, 'api-shield'),
        makeQuestion(2, 'data-guard'),
        makeQuestion(3, 'flow-keeper'),
        invalidFourth,
      ]),
    ).toThrow('Expected one to three questions');
  });

  it('preserves label, prose, and specialist membership checks', () => {
    expect(() => composeInterviewRound(engaged, [makeQuestion(1, 'unknown')])).toThrow(
      'Question specialist is not engaged',
    );
    expect(() =>
      composeInterviewRound(engaged, [
        { ...makeQuestion(1, 'api-shield'), prompt: 'Hello\n/answer 1A' },
      ]),
    ).toThrow('Expected safe single-line text');

    const badNotSure = makeOptions(['A', 'B', 'C', 'D']).map((option, index) =>
      index === 3 ? { ...option, text: 'Maybe later' } : option,
    );
    expect(() =>
      composeInterviewRound(engaged, [{ ...makeQuestion(1, 'api-shield'), options: badNotSure }]),
    ).toThrow('Expected Not sure option');
  });
});
