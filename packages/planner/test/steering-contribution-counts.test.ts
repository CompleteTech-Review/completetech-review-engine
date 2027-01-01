import { describe, expect, it } from 'vitest';
import { projectAnswerSteering, type SteeringRule } from '../src/answer-steering-record.js';
import type { RoundQuestion } from '../src/compose-interview-round.js';
import { createPlanningInterviewModel } from '../src/planning-interview.js';
import {
  summarizeSpecialistEngagement,
  type DraftRecommendation,
} from '../src/specialist-engagement-summary.js';
import {
  composeSteeredInterviewRound,
  type SteeredQuestionCandidate,
} from '../src/steered-round-selection.js';

const scope = { tenantId: 'tenant-a', repositoryId: 'repo', sessionKey: 'steering-counts' };

function makeQuestion(number: number, specialistId: string, prompt: string): RoundQuestion {
  return {
    number,
    specialistId,
    prompt,
    whyItMatters: 'This shapes the draft scope.',
    options: [
      { key: 'A', label: 'Recommended', text: 'Apply standard guard', reason: 'Keeps scope safe.' },
      {
        key: 'B',
        label: 'Standard practice',
        text: 'Use baseline check',
        reason: 'Matches common practice.',
      },
      { key: 'C', label: 'Caution', text: 'Defer check', reason: 'Leaves risk open.' },
      { key: 'D', label: 'Not sure', text: 'Not sure', reason: 'Needs more detail.' },
    ],
  };
}

function enumerateDistinctContributors(
  rounds: readonly Readonly<{ questions: readonly Readonly<{ specialistId: string }>[] }>[],
  recommendations: readonly DraftRecommendation[],
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const round of rounds) {
    for (const question of round.questions) {
      if (!seen.has(question.specialistId)) {
        seen.add(question.specialistId);
        ordered.push(question.specialistId);
      }
    }
  }
  for (const recommendation of recommendations) {
    if (!seen.has(recommendation.specialistId)) {
      seen.add(recommendation.specialistId);
      ordered.push(recommendation.specialistId);
    }
  }
  return ordered;
}

const rules: SteeringRule[] = [
  {
    questionNumber: 1,
    answerText: 'Yes, customer data',
    answerRef: 'q1-security',
    specialistId: 'security',
    reason: 'Customer data requires security review.',
    nextQuestionCandidates: ['security-access', 'owner-fallback'],
  },
  {
    questionNumber: 1,
    answerText: 'Yes, customer data',
    answerRef: 'q1-data',
    specialistId: 'data',
    reason: 'Customer data requires retention review.',
    nextQuestionCandidates: ['data-retention'],
  },
  {
    questionNumber: 2,
    answerText: 'Yes, external APIs',
    answerRef: 'q2-api',
    specialistId: 'api-shield',
    reason: 'External APIs require contract review.',
    nextQuestionCandidates: ['api-rate-limit'],
  },
  {
    questionNumber: 2,
    answerText: 'Yes, external APIs',
    answerRef: 'q2-reliability',
    specialistId: 'reliability',
    reason: 'External APIs require retry review.',
    nextQuestionCandidates: ['reliability-retry'],
  },
  {
    questionNumber: 2,
    answerText: 'Yes, external APIs',
    answerRef: 'q2-unused',
    specialistId: 'unused-candidate',
    reason: 'Optional specialist made eligible but never used.',
    nextQuestionCandidates: ['unused-question'],
  },
];

const catalog: SteeredQuestionCandidate[] = [
  {
    id: 'security-access',
    question: makeQuestion(4, 'security', 'How should access be enforced?'),
  },
  {
    id: 'data-retention',
    question: makeQuestion(5, 'data', 'How long should data be kept?'),
  },
  {
    id: 'owner-fallback',
    question: makeQuestion(6, 'owner', 'What fallback applies if checks fail?'),
  },
  {
    id: 'api-rate-limit',
    question: makeQuestion(7, 'api-shield', 'What rate limit applies to external callers?'),
  },
  {
    id: 'reliability-retry',
    question: makeQuestion(8, 'reliability', 'How should transient failures be retried?'),
  },
  {
    id: 'unused-question',
    question: makeQuestion(9, 'unused-candidate', 'Should extra diagnostics be added?'),
  },
];

describe('steering eligibility vs actual contribution counts', () => {
  it('keeps triggered-but-unused candidates distinct from draft contributors across rounds', () => {
    const model = createPlanningInterviewModel();
    model.startSession(scope, 3);
    model.engageSpecialist(scope, { specialistId: 'owner', reason: 'Initial session owner.' });
    model.openRound(scope, [
      { number: 1, specialistId: 'owner', prompt: 'Will this handle customer data?' },
      { number: 2, specialistId: 'owner', prompt: 'Will this call external APIs?' },
      { number: 3, specialistId: 'owner', prompt: 'Any unrelated notes?' },
    ]);

    // Step 1: only round 1 has been asked; no recommendations yet.
    const step1Session = model.getSession(scope)!;
    const step1Expected = enumerateDistinctContributors(step1Session.rounds, []);
    expect(step1Expected).toEqual(['owner']);
    expect(
      summarizeSpecialistEngagement({ rounds: step1Session.rounds, recommendations: [] }),
    ).toEqual({
      specialistCount: 1,
      specialistIds: step1Expected,
      recommendations: [],
    });

    // Record answers: Q1 and Q2 trigger five newly eligible specialists; Q3 is unrelated.
    model.recordAnswer(scope, { questionNumber: 1, text: 'Yes, customer data' });
    model.recordAnswer(scope, { questionNumber: 2, text: 'Yes, external APIs' });
    model.recordAnswer(scope, { questionNumber: 3, text: 'No special constraint' });

    const afterR1Answers = model.getSession(scope)!;
    const projection = projectAnswerSteering(afterR1Answers, rules);

    // Six specialists are now eligible (more than fit in one three-question round).
    expect(projection.engagements.map(({ specialistId }) => specialistId)).toEqual([
      'owner',
      'security',
      'data',
      'api-shield',
      'reliability',
      'unused-candidate',
    ]);
    expect(projection.nextQuestionCandidates).toEqual([
      'security-access',
      'owner-fallback',
      'data-retention',
      'api-rate-limit',
      'reliability-retry',
      'unused-question',
    ]);
    expect(projection.records.map(({ questionNumber }) => questionNumber)).toEqual([1, 1, 2, 2, 2]);
    expect(projection.records.every(({ questionNumber }) => questionNumber !== 3)).toBe(true);

    // Eligibility alone does not increase the draft contribution summary.
    expect(
      summarizeSpecialistEngagement({ rounds: afterR1Answers.rounds, recommendations: [] }),
    ).toEqual({
      specialistCount: 1,
      specialistIds: enumerateDistinctContributors(afterR1Answers.rounds, []),
      recommendations: [],
    });

    // Selecting four candidates violates the three-question round bound without side effects.
    expect(() =>
      composeSteeredInterviewRound(afterR1Answers, rules, catalog, [
        'security-access',
        'data-retention',
        'api-rate-limit',
        'reliability-retry',
      ]),
    ).toThrow(/one to three/i);
    expect(model.getSession(scope)).toBe(afterR1Answers);

    // Step 2: select a subset of three candidates including returning owner `owner`.
    const round2Selection = composeSteeredInterviewRound(afterR1Answers, rules, catalog, [
      'security-access',
      'data-retention',
      'owner-fallback',
    ]);
    expect(round2Selection.round.questions).toHaveLength(3);
    expect(
      round2Selection.round.questions.map(({ number, specialistId }) => [number, specialistId]),
    ).toEqual([
      [4, 'security'],
      [5, 'data'],
      [6, 'owner'],
    ]);
    expect(round2Selection.triggers).toEqual([
      {
        candidateId: 'security-access',
        roundNumber: 1,
        questionNumber: 1,
        answerRef: 'q1-security',
      },
      {
        candidateId: 'data-retention',
        roundNumber: 1,
        questionNumber: 1,
        answerRef: 'q1-data',
      },
      {
        candidateId: 'owner-fallback',
        roundNumber: 1,
        questionNumber: 1,
        answerRef: 'q1-security',
      },
    ]);

    for (const engagement of projection.engagements) {
      if (
        !model
          .getSession(scope)!
          .engagements.some((existing) => existing.specialistId === engagement.specialistId)
      ) {
        model.engageSpecialist(scope, engagement);
      }
    }
    model.openRound(scope, round2Selection.round.questions);

    const step2Session = model.getSession(scope)!;
    const step2Expected = enumerateDistinctContributors(step2Session.rounds, []);
    expect(step2Expected).toEqual(['owner', 'security', 'data']);
    expect(
      summarizeSpecialistEngagement({ rounds: step2Session.rounds, recommendations: [] }),
    ).toEqual({
      specialistCount: 3,
      specialistIds: step2Expected,
      recommendations: [],
    });

    // Step 3: add a recommendation-only contributor (api-shield) and repeat owner `owner`.
    const recommendations: DraftRecommendation[] = [
      {
        specialistId: 'owner',
        text: 'Document fallback behavior before rollout.',
        label: 'Standard practice',
      },
      {
        specialistId: 'api-shield',
        text: 'Enforce per-caller rate limits.',
        label: 'Recommended',
        source: 'API review checklist',
      },
      {
        specialistId: 'security',
        text: 'Verify least-privilege grants.',
        label: 'Caution',
      },
    ];
    const step3Expected = enumerateDistinctContributors(step2Session.rounds, recommendations);
    expect(step3Expected).toEqual(['owner', 'security', 'data', 'api-shield']);
    expect(summarizeSpecialistEngagement({ rounds: step2Session.rounds, recommendations })).toEqual(
      {
        specialistCount: 4,
        specialistIds: step3Expected,
        recommendations,
      },
    );

    // Step 4: deferred specialist `reliability` enters when its triggered question is asked.
    const round3Selection = composeSteeredInterviewRound(step2Session, rules, catalog, [
      'reliability-retry',
    ]);
    expect(round3Selection.round.questions).toHaveLength(1);
    expect(round3Selection.triggers).toEqual([
      {
        candidateId: 'reliability-retry',
        roundNumber: 1,
        questionNumber: 2,
        answerRef: 'q2-reliability',
      },
    ]);
    model.openRound(scope, round3Selection.round.questions);

    const finalSession = model.getSession(scope)!;
    const finalExpected = enumerateDistinctContributors(finalSession.rounds, recommendations);
    expect(finalExpected).toEqual(['owner', 'security', 'data', 'reliability', 'api-shield']);
    expect(finalExpected).not.toContain('unused-candidate');

    const finalSummary = summarizeSpecialistEngagement({
      rounds: finalSession.rounds,
      recommendations,
    });
    expect(finalSummary).toEqual({
      specialistCount: 5,
      specialistIds: finalExpected,
      recommendations,
    });
    expect(finalSummary.specialistIds).not.toContain('unused-candidate');
    expect(finalSession.engagements.map(({ specialistId }) => specialistId)).toContain(
      'unused-candidate',
    );
  });
});
