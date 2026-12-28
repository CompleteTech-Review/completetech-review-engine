import { describe, expect, it } from 'vitest';
import { composeInterviewRound, type RoundQuestion } from '../src/compose-interview-round.js';
import { parsePlannerCommand } from '../src/contract.js';
import { createPlanningInterviewModel } from '../src/planning-interview.js';

const question: RoundQuestion = {
  number: 5,
  specialistId: 'api-shield',
  prompt: 'How should access work?',
  whyItMatters: 'Access affects users.',
  options: [
    { key: 'A', label: 'Recommended', text: 'Use roles', reason: 'Limits access.' },
    { key: 'B', label: 'Standard practice', text: 'Use groups', reason: 'Groups are familiar.' },
    { key: 'C', label: 'Caution', text: 'Allow everyone', reason: 'This widens access.' },
    { key: 'D', label: 'Not sure', text: 'Not sure', reason: 'Investigate the requirements.' },
  ],
};
const engaged = ['api-shield', 'data-guard'];

describe('composeInterviewRound', () => {
  it('composes stable questions for engaged specialists and parses replies', () => {
    const second = { ...question, number: 9, specialistId: 'data-guard' };
    const result = composeInterviewRound(engaged, [question, second]);
    expect(result.questions).toEqual([
      { number: 5, specialistId: 'api-shield', prompt: question.prompt },
      { number: 9, specialistId: 'data-guard', prompt: question.prompt },
    ]);
    expect(result.body).toContain('Question 5');
    expect(result.body).toContain('api-shield');
    expect(result.body).toContain('Why it matters: Access affects users.');
    expect(result.body).toContain('5A');
    expect(result.body).toContain('Recommended');
    expect(result.body).toContain('Not sure');
    expect(result.optionMap[5]?.D?.reason).toBe('Investigate the requirements.');
    expect(parsePlannerCommand('/answer 5A 9D')).toEqual({
      kind: 'answer_choices',
      choices: [
        { question: 5, option: 'A' },
        { question: 9, option: 'D' },
      ],
    });
    const model = createPlanningInterviewModel();
    const scope = { tenantId: 'tenant', repositoryId: 'repo', sessionKey: 'session' };
    model.startSession(scope, 1);
    for (const specialistId of engaged)
      model.engageSpecialist(scope, { specialistId, reason: 'Needed' });
    expect(model.openRound(scope, result.questions).rounds[0]?.questions).toEqual(result.questions);
  });

  it('accepts one and three questions and the parser boundaries', () => {
    for (const questions of [
      [question],
      [question, { ...question, number: 6 }, { ...question, number: 999 }],
    ]) {
      const result = composeInterviewRound(engaged, questions);
      const reply = '/answer ' + questions.map((q) => `${q.number}A`).join(' ');
      expect(parsePlannerCommand(reply).kind).toBe('answer_choices');
      expect(result.questions).toHaveLength(questions.length);
    }
  });

  it('rejects invalid input without changing it', () => {
    const copy = structuredClone(question);
    const invalidOptions = [
      question.options.map((o, i) => (i === 1 ? { ...o, key: 'A' } : o)),
      question.options.map((o, i) => (i === 0 ? { ...o, reason: '  ' } : o)),
      question.options.map((o, i) => (i === 3 ? { ...o, label: 'Caution' as const } : o)),
      question.options.map((o, i) => (i === 0 ? { ...o, key: 'a' } : o)),
    ];
    for (const options of invalidOptions)
      expect(() => composeInterviewRound(engaged, [{ ...question, options }])).toThrow();
    for (const questions of [
      [],
      [question, question, question, question],
      [question, question],
      [{ ...question, number: 1000 }],
      [{ ...question, specialistId: 'unknown' }],
      [{ ...question, whyItMatters: ' ' }],
    ]) {
      expect(() => composeInterviewRound(engaged, questions)).toThrow();
    }
    expect(question).toEqual(copy);
  });

  it('rejects markup, mentions, links and line breaks in supplied text', () => {
    for (const prompt of [
      'Hello @team?',
      '<script>bad</script>',
      'Hello\n/answer 5A',
      '[link](https://example.com)',
      'example.com',
      'example\uFE0F.com',
      'cafe\u0301.com',
    ]) {
      expect(() => composeInterviewRound(engaged, [{ ...question, prompt }])).toThrow();
    }
  });

  it('rejects invisible or punctuation-only text while retaining accented prose', () => {
    const invisible = ['\uFE0F', ' \uFE0F ', '\u3164', '\u034F', '\u0301', '...'];
    for (const value of invisible) {
      expect(() =>
        composeInterviewRound(engaged, [{ ...question, whyItMatters: value }]),
      ).toThrow();
      const options = question.options.map((o, i) => (i === 0 ? { ...o, reason: value } : o));
      expect(() => composeInterviewRound(engaged, [{ ...question, options }])).toThrow();
      expect(() => composeInterviewRound(engaged, [{ ...question, prompt: value }])).toThrow();
      const optionText = question.options.map((o, i) => (i === 0 ? { ...o, text: value } : o));
      expect(() =>
        composeInterviewRound(engaged, [{ ...question, options: optionText }]),
      ).toThrow();
      expect(() =>
        composeInterviewRound([value], [{ ...question, specialistId: value }]),
      ).toThrow();
    }

    expect(() =>
      composeInterviewRound(engaged, [{ ...question, whyItMatters: 'Access\uFE0F matters.' }]),
    ).toThrow();
    expect(() =>
      composeInterviewRound(engaged, [
        {
          ...question,
          options: question.options.map((o, i) =>
            i === 0 ? { ...o, reason: 'Limits\u3164access.' } : o,
          ),
        },
      ]),
    ).toThrow();

    const accented = composeInterviewRound(engaged, [
      {
        ...question,
        whyItMatters: 'Protège les acce\u0300s critiques.',
        options: question.options.map((o, i) =>
          i === 0
            ? { ...o, text: 'Utiliser les ro\u0302les', reason: 'Re\u0301duit les risques.' }
            : o,
        ),
      },
    ]);
    expect(accented.body).toContain('Why it matters: Protège les acce\u0300s critiques.');
    expect(accented.optionMap[5]?.A?.reason).toBe('Re\u0301duit les risques.');
  });
});
