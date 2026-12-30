import { describe, expect, it } from 'vitest';
import { type SteeringRule } from '../src/answer-steering-record.js';
import {
  composeSteeredInterviewRound,
  type SteeredQuestionCandidate,
} from '../src/steered-round-selection.js';
import { createPlanningInterviewModel } from '../src/planning-interview.js';

const scope = { tenantId: 'tenant', repositoryId: 'repo', sessionKey: 'one' };

function question(number: number, specialistId: string, prompt: string) {
  return {
    number,
    specialistId,
    prompt,
    whyItMatters: 'This affects the review.',
    options: [
      { key: 'A', label: 'Recommended' as const, text: 'Use the approach', reason: 'It is clear.' },
      {
        key: 'B',
        label: 'Standard practice' as const,
        text: 'Use a common approach',
        reason: 'It is familiar.',
      },
      {
        key: 'C',
        label: 'Caution' as const,
        text: 'Skip the approach',
        reason: 'It leaves a gap.',
      },
      { key: 'D', label: 'Not sure' as const, text: 'Not sure', reason: 'More detail is needed.' },
    ],
  };
}

const rules: SteeringRule[] = [
  {
    questionNumber: 1,
    answerText: 'Yes',
    answerRef: 'answer-ref-one',
    specialistId: 'security',
    reason: 'Security is now in scope.',
    nextQuestionCandidates: ['security-question', 'shared-question'],
  },
  {
    questionNumber: 2,
    answerText: 'Yes',
    answerRef: 'answer-ref-two',
    specialistId: 'data',
    reason: 'Data review is now in scope.',
    nextQuestionCandidates: ['data-question'],
  },
];

function acceptedSession(key: string, answers: { questionNumber: number; text: string }[]) {
  const model = createPlanningInterviewModel();
  const selectedScope = { ...scope, sessionKey: key };
  model.startSession(selectedScope, 2);
  model.engageSpecialist(selectedScope, { specialistId: 'owner', reason: 'Initial scope.' });
  model.engageSpecialist(selectedScope, { specialistId: 'security', reason: 'Already engaged.' });
  model.openRound(selectedScope, [
    { number: 1, specialistId: 'owner', prompt: 'Is security in scope?' },
    { number: 2, specialistId: 'owner', prompt: 'Is data in scope?' },
    { number: 3, specialistId: 'owner', prompt: 'Any other constraints?' },
  ]);
  for (const answer of answers) model.recordAnswer(selectedScope, answer);
  return model.getSession(selectedScope)!;
}

const candidates: SteeredQuestionCandidate[] = [
  { id: 'security-question', question: question(4, 'security', 'How should access be reviewed?') },
  { id: 'data-question', question: question(5, 'data', 'How should data be retained?') },
  { id: 'shared-question', question: question(6, 'owner', 'What fallback is needed?') },
];

describe('composeSteeredInterviewRound', () => {
  it('resolves selected candidates from multiple triggers and retains answer references only', () => {
    const session = acceptedSession('one', [
      { questionNumber: 1, text: 'Yes' },
      { questionNumber: 2, text: 'Yes' },
      { questionNumber: 3, text: 'Private answer text' },
    ]);
    const result = composeSteeredInterviewRound(session, rules, candidates, [
      'security-question',
      'data-question',
      'shared-question',
    ]);
    expect(
      result.round.questions.map(({ number, specialistId }) => [number, specialistId]),
    ).toEqual([
      [4, 'security'],
      [5, 'data'],
      [6, 'owner'],
    ]);
    expect(result.triggers).toEqual([
      {
        candidateId: 'security-question',
        roundNumber: 1,
        questionNumber: 1,
        answerRef: 'answer-ref-one',
      },
      {
        candidateId: 'data-question',
        roundNumber: 1,
        questionNumber: 2,
        answerRef: 'answer-ref-two',
      },
      {
        candidateId: 'shared-question',
        roundNumber: 1,
        questionNumber: 1,
        answerRef: 'answer-ref-one',
      },
    ]);
    expect(result.round.body).not.toContain('Private answer text');
    expect(result.round.body).toContain('Question 4 (security)');
  });

  it('rejects candidates without matching answers, duplicate IDs, unresolved IDs and reused numbers', () => {
    const session = acceptedSession('one', [{ questionNumber: 1, text: 'No' }]);
    expect(() =>
      composeSteeredInterviewRound(session, rules, candidates, ['security-question']),
    ).toThrow(/trigger/i);
    const triggered = acceptedSession('one', [{ questionNumber: 1, text: 'Yes' }]);
    expect(() => composeSteeredInterviewRound(triggered, rules, candidates, ['missing'])).toThrow(
      /unresolved/i,
    );
    expect(() =>
      composeSteeredInterviewRound(triggered, rules, candidates, [
        'security-question',
        'security-question',
      ]),
    ).toThrow(/unique/i);
    expect(() =>
      composeSteeredInterviewRound(
        triggered,
        rules,
        [{ id: 'security-question', question: question(1, 'security', 'Duplicate number?') }],
        ['security-question'],
      ),
    ).toThrow(/already exists/i);
  });

  it('rejects an unengaged question owner and keeps independent session triggers isolated', () => {
    const first = acceptedSession('one', [{ questionNumber: 1, text: 'Yes' }]);
    const invalidOwner = [
      { id: 'security-question', question: question(4, 'unknown', 'Who owns this?') },
    ];
    expect(() =>
      composeSteeredInterviewRound(first, rules, invalidOwner, ['security-question']),
    ).toThrow(/not engaged/i);
    const other = acceptedSession('two', [{ questionNumber: 1, text: 'No' }]);
    expect(() =>
      composeSteeredInterviewRound(other, rules, candidates, ['security-question']),
    ).toThrow(/trigger/i);
  });
});
