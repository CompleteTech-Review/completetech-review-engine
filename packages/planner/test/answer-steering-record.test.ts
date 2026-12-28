import { describe, expect, it } from 'vitest';
import { createPlanningInterviewModel } from '../src/planning-interview.js';
import { projectAnswerSteering, type SteeringRule } from '../src/answer-steering-record.js';

const scope = { tenantId: 'tenant', repositoryId: 'repo', sessionKey: 'one' };
const rules: SteeringRule[] = [
  {
    questionNumber: 1,
    answerText: 'Yes',
    answerRef: 'yes',
    specialistId: 'security',
    reason: 'Security is in scope',
    nextQuestionCandidates: ['threats', 'controls'],
  },
  {
    questionNumber: 2,
    answerText: 'Yes',
    answerRef: 'yes-too',
    specialistId: 'security',
    reason: 'Security is in scope again',
    nextQuestionCandidates: ['controls', 'audit'],
  },
];

function session(answers: { questionNumber: number; text: string }[], key = 'one') {
  const model = createPlanningInterviewModel();
  const selectedScope = { ...scope, sessionKey: key };
  model.startSession(selectedScope, 2);
  model.engageSpecialist(selectedScope, { specialistId: 'design', reason: 'Initial' });
  model.openRound(
    selectedScope,
    [1, 2].map((number) => ({ number, specialistId: 'design', prompt: `Question ${number}` })),
  );
  for (const answer of answers) model.recordAnswer(selectedScope, answer);
  return model.getSession(selectedScope)!;
}

describe('answer steering projection', () => {
  it('rejects sparse candidate arrays even when the rule matches', () => {
    const candidates = new Array<string>(2);
    candidates[0] = 'audit';
    expect(() =>
      projectAnswerSteering(session([{ questionNumber: 1, text: 'Yes' }]), [
        { ...rules[0]!, nextQuestionCandidates: candidates },
      ]),
    ).toThrow(/invalid steering rule/i);
  });

  it('records matched answer provenance and adds only the matching specialist and candidates', () => {
    const input = session([
      { questionNumber: 1, text: 'Yes' },
      { questionNumber: 2, text: 'No' },
    ]);
    const result = projectAnswerSteering(input, rules);
    expect(result).toEqual({
      scope,
      engagements: [
        { specialistId: 'design', reason: 'Initial' },
        { specialistId: 'security', reason: 'Security is in scope' },
      ],
      records: [
        {
          roundNumber: 1,
          questionNumber: 1,
          answerRef: 'yes',
          specialistId: 'security',
          newlyEngaged: true,
          nextQuestionCandidates: ['threats', 'controls'],
        },
      ],
      nextQuestionCandidates: ['threats', 'controls'],
    });
    expect(input.engagements).toEqual([{ specialistId: 'design', reason: 'Initial' }]);
  });

  it('keeps both distinct triggers but engages the specialist once and deduplicates candidates', () => {
    const input = session([
      { questionNumber: 1, text: 'Yes' },
      { questionNumber: 2, text: 'Yes' },
    ]);
    const result = projectAnswerSteering(input, [...rules, rules[0]!]);
    expect(result.engagements).toHaveLength(2);
    expect(
      result.records.map(({ questionNumber, newlyEngaged }) => [questionNumber, newlyEngaged]),
    ).toEqual([
      [1, true],
      [2, false],
    ]);
    expect(result.nextQuestionCandidates).toEqual(['threats', 'controls', 'audit']);
    expect(projectAnswerSteering(input, [...rules, rules[0]!])).toEqual(result);
  });

  it('rejects an answer for an unknown question without changing input', () => {
    const input = session([]);
    const invalid = { ...input, answers: [{ questionNumber: 99, text: 'Yes' }] };
    expect(() => projectAnswerSteering(invalid, rules)).toThrow(/question/i);
    expect(input.answers).toEqual([]);
  });

  it('does not carry state between sessions with the same question number', () => {
    const first = projectAnswerSteering(session([{ questionNumber: 1, text: 'Yes' }]), rules);
    const second = projectAnswerSteering(
      session([{ questionNumber: 1, text: 'No' }], 'two'),
      rules,
    );
    expect(first.records).toHaveLength(1);
    expect(second.scope.sessionKey).toBe('two');
    expect(second.records).toEqual([]);
    expect(second.engagements).toEqual([{ specialistId: 'design', reason: 'Initial' }]);
  });

  it('preserves an existing specialist and records a trigger without reengaging', () => {
    const input = session([{ questionNumber: 1, text: 'Yes' }]);
    const withExisting = {
      ...input,
      engagements: [...input.engagements, { specialistId: 'security', reason: 'Already engaged' }],
    };
    const result = projectAnswerSteering(withExisting, rules);
    expect(result.engagements).toEqual(withExisting.engagements);
    expect(result.records[0]?.newlyEngaged).toBe(false);
  });

  it('rejects conflicting effects for one trigger without mutating the snapshot', () => {
    const input = session([{ questionNumber: 1, text: 'Yes' }]);
    expect(() =>
      projectAnswerSteering(input, [rules[0]!, { ...rules[0]!, reason: 'Different' }]),
    ).toThrow(/conflicting/i);
    expect(input.engagements).toEqual([{ specialistId: 'design', reason: 'Initial' }]);
  });

  it('records the actual round for a later answer', () => {
    const model = createPlanningInterviewModel();
    model.startSession(scope, 2);
    model.engageSpecialist(scope, { specialistId: 'design', reason: 'Initial' });
    model.openRound(scope, [{ number: 3, specialistId: 'design', prompt: 'First' }]);
    model.openRound(scope, [{ number: 1, specialistId: 'design', prompt: 'Second' }]);
    model.recordAnswer(scope, { questionNumber: 1, text: 'Yes' });
    expect(projectAnswerSteering(model.getSession(scope)!, rules).records[0]?.roundNumber).toBe(2);
  });
});
