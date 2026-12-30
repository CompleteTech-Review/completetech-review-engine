import { describe, expect, it } from 'vitest';
import { projectAnswerSteering, type SteeringRule } from '../src/answer-steering-record.js';
import { composeInterviewRound, type RoundQuestion } from '../src/compose-interview-round.js';
import {
  createPlanningInterviewModel,
  type PlanningInterviewScope,
} from '../src/planning-interview.js';

const firstQuestions: RoundQuestion[] = [
  {
    number: 1,
    specialistId: 'api-shield',
    prompt: 'How should access be limited?',
    whyItMatters: 'Access controls reduce exposure.',
    options: [
      { key: 'A', label: 'Recommended', text: 'Use role checks', reason: 'Roles define access.' },
      {
        key: 'B',
        label: 'Standard practice',
        text: 'Use scoped permissions',
        reason: 'Scopes limit each grant.',
      },
      { key: 'C', label: 'Caution', text: 'Allow all users', reason: 'This expands access.' },
      { key: 'D', label: 'Not sure', text: 'Not sure', reason: 'Clarify the requirements.' },
    ],
  },
  {
    number: 2,
    specialistId: 'api-shield',
    prompt: 'Is audit logging needed?',
    whyItMatters: 'Logs help investigate changes.',
    options: [
      { key: 'A', label: 'Recommended', text: 'Record changes', reason: 'Changes stay traceable.' },
      {
        key: 'B',
        label: 'Standard practice',
        text: 'Record access only',
        reason: 'Access is observable.',
      },
      { key: 'C', label: 'Caution', text: 'Keep no logs', reason: 'Investigation is limited.' },
      { key: 'D', label: 'Not sure', text: 'Not sure', reason: 'Clarify the requirements.' },
    ],
  },
  {
    number: 3,
    specialistId: 'api-shield',
    prompt: 'Which clients are supported?',
    whyItMatters: 'Client needs affect compatibility.',
    options: [
      { key: 'A', label: 'Recommended', text: 'Browser clients', reason: 'Browsers are in scope.' },
      {
        key: 'B',
        label: 'Standard practice',
        text: 'Browser and mobile clients',
        reason: 'Both are common.',
      },
      { key: 'C', label: 'Caution', text: 'All client types', reason: 'This broadens support.' },
      { key: 'D', label: 'Not sure', text: 'Not sure', reason: 'Clarify the requirements.' },
    ],
  },
];

const scope = { tenantId: 'tenant-a', repositoryId: 'repo', sessionKey: 'shared-key' };
const rules: SteeringRule[] = [
  {
    questionNumber: 1,
    answerText: 'Use scoped permissions',
    answerRef: 'q1-option-b',
    specialistId: 'data-guard',
    reason: 'Scoped access needs data handling review.',
    nextQuestionCandidates: ['retention', 'access-audit'],
  },
];

function openFirstRound(
  model: ReturnType<typeof createPlanningInterviewModel>,
  selectedScope: PlanningInterviewScope,
) {
  model.startSession(selectedScope, 2);
  model.engageSpecialist(selectedScope, { specialistId: 'api-shield', reason: 'Access review' });
  const composed = composeInterviewRound(['api-shield'], firstQuestions);
  model.openRound(selectedScope, composed.questions);
  return composed;
}

describe('two-round interview steering replay', () => {
  it('resolves displayed options, applies exact caller rules, and scopes replay state', () => {
    const model = createPlanningInterviewModel();
    const first = openFirstRound(model, scope);
    expect(first.questions).toEqual(
      firstQuestions.map(({ number, specialistId, prompt }) => ({ number, specialistId, prompt })),
    );
    expect(first.questions).toHaveLength(3);
    expect(first.optionMap[2]?.D).toEqual({
      key: 'D',
      label: 'Not sure',
      text: 'Not sure',
      reason: 'Clarify the requirements.',
    });
    expect(() =>
      composeInterviewRound(
        ['api-shield'],
        [...firstQuestions, { ...firstQuestions[0]!, number: 4 }],
      ),
    ).toThrow(/one to three/i);
    const replies = [
      { questionNumber: 1, optionKey: 'B' },
      { questionNumber: 2, optionKey: 'D' },
      { questionNumber: 3, optionKey: 'A' },
    ];
    for (const reply of replies) {
      const selected = first.optionMap[reply.questionNumber]?.[reply.optionKey];
      expect(selected).toBeDefined();
      model.recordAnswer(scope, { questionNumber: reply.questionNumber, text: selected!.text });
    }

    const projection = projectAnswerSteering(model.getSession(scope)!, rules);
    expect(projection.records).toEqual([
      {
        roundNumber: 1,
        questionNumber: 1,
        answerRef: 'q1-option-b',
        specialistId: 'data-guard',
        newlyEngaged: true,
        nextQuestionCandidates: ['retention', 'access-audit'],
      },
    ]);
    expect(projection.engagements).toEqual([
      { specialistId: 'api-shield', reason: 'Access review' },
      { specialistId: 'data-guard', reason: 'Scoped access needs data handling review.' },
    ]);
    expect(projection.nextQuestionCandidates).toEqual(['retention', 'access-audit']);
    expect(model.getSession(scope)?.answers).toEqual([
      { questionNumber: 1, text: 'Use scoped permissions' },
      { questionNumber: 2, text: 'Not sure' },
      { questionNumber: 3, text: 'Browser clients' },
    ]);

    const second = composeInterviewRound(
      projection.engagements.map((item) => item.specialistId),
      [
        {
          number: 4,
          specialistId: 'data-guard',
          prompt: 'How long should records be retained?',
          whyItMatters: 'Retention affects data handling.',
          options: [
            {
              key: 'A',
              label: 'Recommended',
              text: 'Keep for one year',
              reason: 'Supports review.',
            },
            {
              key: 'B',
              label: 'Standard practice',
              text: 'Keep for six months',
              reason: 'Limits stored data.',
            },
            {
              key: 'C',
              label: 'Caution',
              text: 'Keep indefinitely',
              reason: 'This retains more data.',
            },
            { key: 'D', label: 'Not sure', text: 'Not sure', reason: 'Clarify retention needs.' },
          ],
        },
      ],
    );
    expect(second.questions).toEqual([
      {
        number: 4,
        specialistId: 'data-guard',
        prompt: 'How long should records be retained?',
      },
    ]);
    expect(second.body).toContain('Question 4 (data-guard)');
    expect(second.optionMap[4]?.A?.label).toBe('Recommended');
    expect(second.optionMap[4]?.A?.reason).toBe('Supports review.');
    expect(second.questions).toHaveLength(1);
    model.engageSpecialist(scope, projection.engagements[1]!);
    model.openRound(scope, second.questions);
    model.recordAnswer(scope, { questionNumber: 4, text: second.optionMap[4]!.B!.text });
    expect(model.getSession(scope)?.rounds.map((round) => round.number)).toEqual([1, 2]);
    expect(model.getSession(scope)?.answers).toEqual([
      { questionNumber: 1, text: 'Use scoped permissions' },
      { questionNumber: 2, text: 'Not sure' },
      { questionNumber: 3, text: 'Browser clients' },
      { questionNumber: 4, text: 'Keep for six months' },
    ]);

    const otherTenant = { ...scope, tenantId: 'tenant-b' };
    const otherFirst = openFirstRound(model, otherTenant);
    model.recordAnswer(otherTenant, {
      questionNumber: 1,
      text: otherFirst.optionMap[1]!.A!.text,
    });
    const otherProjection = projectAnswerSteering(model.getSession(otherTenant)!, rules);
    expect(otherProjection.records).toEqual([]);
    expect(otherProjection.engagements).toEqual([
      { specialistId: 'api-shield', reason: 'Access review' },
    ]);
    expect(model.getSession(otherTenant)?.rounds).toHaveLength(1);
    expect(model.getSession(scope)?.rounds).toHaveLength(2);
  });
});
