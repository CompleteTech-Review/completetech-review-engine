import { describe, expect, it } from 'vitest';
import { type SteeringRule } from '../src/answer-steering-record.js';
import {
  composeSteeredInterviewRound,
  composeSteeredInterviewRoundTrace,
  type SteeredQuestionCandidate,
} from '../src/steered-round-selection.js';
import { createPlanningInterviewModel } from '../src/planning-interview.js';

const scope = { tenantId: 'tenant', repositoryId: 'repo', sessionKey: 'trace-one' };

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

function twoRoundSession(key = 'trace-one') {
  const model = createPlanningInterviewModel();
  const selectedScope = { ...scope, sessionKey: key };
  model.startSession(selectedScope, 3);
  model.engageSpecialist(selectedScope, { specialistId: 'owner', reason: 'Initial scope.' });
  model.openRound(selectedScope, [
    { number: 1, specialistId: 'owner', prompt: 'Is security in scope?' },
    { number: 2, specialistId: 'owner', prompt: 'Any private context?' },
  ]);
  model.recordAnswer(selectedScope, { questionNumber: 1, text: 'Yes, sensitive secret one' });
  model.recordAnswer(selectedScope, { questionNumber: 2, text: 'Unmatched private answer' });
  model.openRound(selectedScope, [
    { number: 3, specialistId: 'owner', prompt: 'Is data retention in scope?' },
  ]);
  model.recordAnswer(selectedScope, { questionNumber: 3, text: 'Yes, sensitive secret two' });
  return model.getSession(selectedScope)!;
}

const candidates: SteeredQuestionCandidate[] = [
  { id: 'shared-question', question: question(4, 'owner', 'What fallback is needed?') },
  { id: 'security-question', question: question(5, 'security', 'How should access be reviewed?') },
  { id: 'data-question', question: question(6, 'data', 'How should data be retained?') },
  { id: 'extra-question', question: question(7, 'owner', 'What extra check is needed?') },
];

describe('composeSteeredInterviewRoundTrace', () => {
  it('preserves provenance from two rounds nominating one candidate and suppresses private text', () => {
    const session = twoRoundSession();
    const rules: SteeringRule[] = [
      {
        questionNumber: 1,
        answerText: 'Yes, sensitive secret one',
        answerRef: 'answer-ref-r1-q1',
        specialistId: 'security',
        reason: 'Security is now in scope.',
        nextQuestionCandidates: ['shared-question', 'security-question'],
      },
      {
        questionNumber: 3,
        answerText: 'Yes, sensitive secret two',
        answerRef: 'answer-ref-r2-q3',
        specialistId: 'data',
        reason: 'Data review is now in scope.',
        nextQuestionCandidates: ['shared-question', 'data-question'],
      },
    ];

    const traceResult = composeSteeredInterviewRoundTrace(session, rules, candidates, [
      'shared-question',
    ]);
    expect(traceResult.round.questions).toHaveLength(1);
    expect(traceResult.traces).toEqual([
      {
        candidateId: 'shared-question',
        triggers: [
          {
            roundNumber: 1,
            questionNumber: 1,
            answerRef: 'answer-ref-r1-q1',
            specialistId: 'security',
          },
          {
            roundNumber: 2,
            questionNumber: 3,
            answerRef: 'answer-ref-r2-q3',
            specialistId: 'data',
          },
        ],
      },
    ]);
    expect(traceResult.round.body).not.toContain('sensitive secret');
    expect(traceResult.round.body).not.toContain('Unmatched private answer');
    expect(JSON.stringify(traceResult.traces)).not.toContain('sensitive secret');
    expect(JSON.stringify(traceResult.traces)).not.toContain('Unmatched private answer');

    // Existing single-trigger helper keeps its exact first-match shape.
    const singleResult = composeSteeredInterviewRound(session, rules, candidates, [
      'shared-question',
    ]);
    expect(singleResult.triggers).toEqual([
      {
        candidateId: 'shared-question',
        roundNumber: 1,
        questionNumber: 1,
        answerRef: 'answer-ref-r1-q1',
      },
    ]);
    expect(singleResult.round.body).toBe(traceResult.round.body);
  });

  it('handles one answer nominating several candidates, duplicate rules, and distinct refs', () => {
    const session = twoRoundSession('trace-two');
    const rules: SteeringRule[] = [
      {
        questionNumber: 1,
        answerText: 'Yes, sensitive secret one',
        answerRef: 'answer-ref-a',
        specialistId: 'security',
        reason: 'Security is now in scope.',
        nextQuestionCandidates: ['security-question', 'shared-question'],
      },
      // Exact duplicate rule should be suppressed.
      {
        questionNumber: 1,
        answerText: 'Yes, sensitive secret one',
        answerRef: 'answer-ref-a',
        specialistId: 'security',
        reason: 'Security is now in scope.',
        nextQuestionCandidates: ['security-question', 'shared-question'],
      },
      // Same question and answerRef but distinct specialistId must be preserved.
      {
        questionNumber: 1,
        answerText: 'Yes, sensitive secret one',
        answerRef: 'answer-ref-a',
        specialistId: 'data',
        reason: 'Data is also in scope.',
        nextQuestionCandidates: ['shared-question', 'data-question'],
      },
      // Same question and specialistId but distinct answerRef must be preserved.
      {
        questionNumber: 1,
        answerText: 'Yes, sensitive secret one',
        answerRef: 'answer-ref-b',
        specialistId: 'security',
        reason: 'Second reference confirms scope.',
        nextQuestionCandidates: ['shared-question'],
      },
    ];

    const result = composeSteeredInterviewRoundTrace(session, rules, candidates, [
      'security-question',
      'data-question',
      'shared-question',
    ]);

    expect(
      result.round.questions.map(({ number, specialistId }) => [number, specialistId]),
    ).toEqual([
      [5, 'security'],
      [6, 'data'],
      [4, 'owner'],
    ]);
    // Each selected question is rendered exactly once.
    expect(result.round.body.match(/Question 4 \(owner\):/g)).toHaveLength(1);
    expect(result.round.body.match(/Question 5 \(security\):/g)).toHaveLength(1);
    expect(result.round.body.match(/Question 6 \(data\):/g)).toHaveLength(1);

    expect(result.traces).toEqual([
      {
        candidateId: 'security-question',
        triggers: [
          {
            roundNumber: 1,
            questionNumber: 1,
            answerRef: 'answer-ref-a',
            specialistId: 'security',
          },
        ],
      },
      {
        candidateId: 'data-question',
        triggers: [
          {
            roundNumber: 1,
            questionNumber: 1,
            answerRef: 'answer-ref-a',
            specialistId: 'data',
          },
        ],
      },
      {
        candidateId: 'shared-question',
        triggers: [
          {
            roundNumber: 1,
            questionNumber: 1,
            answerRef: 'answer-ref-a',
            specialistId: 'security',
          },
          {
            roundNumber: 1,
            questionNumber: 1,
            answerRef: 'answer-ref-a',
            specialistId: 'data',
          },
          {
            roundNumber: 1,
            questionNumber: 1,
            answerRef: 'answer-ref-b',
            specialistId: 'security',
          },
        ],
      },
    ]);
    expect(JSON.stringify(result.traces)).not.toContain('sensitive secret');
    expect(JSON.stringify(result.traces)).not.toContain('Unmatched private answer');
  });

  it('keeps existing ownership, round bounds, and candidate validation checks', () => {
    const session = twoRoundSession('trace-three');
    const rules: SteeringRule[] = [
      {
        questionNumber: 1,
        answerText: 'Yes, sensitive secret one',
        answerRef: 'answer-ref-r1-q1',
        specialistId: 'security',
        reason: 'Security is now in scope.',
        nextQuestionCandidates: [
          'shared-question',
          'security-question',
          'data-question',
          'extra-question',
        ],
      },
    ];

    // Round bounds: 0 or 4 selected questions rejected.
    expect(() => composeSteeredInterviewRoundTrace(session, rules, candidates, [])).toThrow(
      /one to three/i,
    );
    expect(() =>
      composeSteeredInterviewRoundTrace(session, rules, candidates, [
        'shared-question',
        'security-question',
        'data-question',
        'extra-question',
      ]),
    ).toThrow(/one to three/i);

    // Ownership: unengaged specialist rejected.
    expect(() =>
      composeSteeredInterviewRoundTrace(session, rules, candidates, ['data-question']),
    ).toThrow(/not engaged/i);

    // Unmatched candidate rejected.
    expect(() =>
      composeSteeredInterviewRoundTrace(
        session,
        rules,
        [{ id: 'unmatched', question: question(8, 'owner', 'No trigger here?') }],
        ['unmatched'],
      ),
    ).toThrow(/trigger/i);

    // Duplicate selection and reused question number rejected.
    expect(() =>
      composeSteeredInterviewRoundTrace(session, rules, candidates, [
        'shared-question',
        'shared-question',
      ]),
    ).toThrow(/unique/i);
    expect(() =>
      composeSteeredInterviewRoundTrace(
        session,
        rules,
        [{ id: 'shared-question', question: question(1, 'owner', 'Already used?') }],
        ['shared-question'],
      ),
    ).toThrow(/already exists/i);
  });
});
