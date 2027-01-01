import { describe, expect, it } from 'vitest';
import { projectAnswerSteering, type SteeringRule } from '../src/answer-steering-record.js';
import {
  composeSteeredInterviewRound,
  type SteeredQuestionCandidate,
} from '../src/steered-round-selection.js';
import { createPlanningInterviewModel } from '../src/planning-interview.js';

const scope = { tenantId: 'tenant', repositoryId: 'repo', sessionKey: 'one' };
const rules: SteeringRule[] = [
  {
    questionNumber: 1,
    answerText: 'Yes',
    answerRef: 'answer-ref-one',
    specialistId: 'security',
    reason: 'Security is in scope.',
    nextQuestionCandidates: ['security-question'],
  },
];
const candidate: SteeredQuestionCandidate = {
  id: 'security-question',
  question: {
    number: 2,
    specialistId: 'security',
    prompt: 'How should access be reviewed?',
    whyItMatters: 'This affects the review.',
    options: [
      { key: 'A', label: 'Recommended', text: 'Use the approach', reason: 'It is clear.' },
      {
        key: 'B',
        label: 'Standard practice',
        text: 'Use a common approach',
        reason: 'It is familiar.',
      },
      { key: 'C', label: 'Caution', text: 'Skip the approach', reason: 'It leaves a gap.' },
      { key: 'D', label: 'Not sure', text: 'Not sure', reason: 'More detail is needed.' },
    ],
  },
};

function answeredModel(key: string, roundLimit: number) {
  const model = createPlanningInterviewModel();
  const selectedScope = { ...scope, sessionKey: key };
  model.startSession(selectedScope, roundLimit);
  model.engageSpecialist(selectedScope, { specialistId: 'owner', reason: 'Initial scope.' });
  model.openRound(selectedScope, [
    { number: 1, specialistId: 'owner', prompt: 'Is security in scope?' },
  ]);
  model.recordAnswer(selectedScope, { questionNumber: 1, text: 'Yes' });
  return { model, scope: selectedScope };
}

describe('composeSteeredInterviewRound lifecycle', () => {
  it('allows the last permitted selection and rejects another at the limit without changing state', () => {
    const { model, scope: selectedScope } = answeredModel('one', 2);
    const session = model.getSession(selectedScope)!;
    const selection = composeSteeredInterviewRound(session, rules, [candidate], [candidate.id]);
    expect(selection.round.questions).toEqual([
      { number: 2, specialistId: 'security', prompt: 'How should access be reviewed?' },
    ]);
    expect(selection.triggers).toEqual([
      {
        candidateId: candidate.id,
        roundNumber: 1,
        questionNumber: 1,
        answerRef: 'answer-ref-one',
      },
    ]);
    const projected = projectAnswerSteering(session, rules);
    for (const engagement of projected.engagements) {
      if (!session.engagements.some(({ specialistId }) => specialistId === engagement.specialistId))
        model.engageSpecialist(selectedScope, engagement);
    }
    const opened = model.openRound(selectedScope, selection.round.questions);
    expect(opened.rounds).toHaveLength(2);
    expect(opened.engagements.map(({ specialistId }) => specialistId)).toEqual([
      'owner',
      'security',
    ]);

    const beforeRejectedSelection = model.getSession(selectedScope);
    expect(() =>
      composeSteeredInterviewRound(beforeRejectedSelection!, rules, [candidate], [candidate.id]),
    ).toThrow(/round limit/i);
    expect(model.getSession(selectedScope)).toBe(beforeRejectedSelection);
  });

  it('rejects a finished interview with unused rounds and leaves its snapshot unchanged', () => {
    const { model, scope: selectedScope } = answeredModel('finished', 3);
    model.finishInterview(selectedScope);
    const finished = model.getSession(selectedScope);
    expect(finished?.rounds).toHaveLength(1);
    expect(finished?.status).toBe('interview_complete');
    expect(() =>
      composeSteeredInterviewRound(finished!, rules, [candidate], [candidate.id]),
    ).toThrow(/active interview/i);
    expect(model.getSession(selectedScope)).toBe(finished);
  });

  it('keeps same-number triggers isolated between sessions', () => {
    const first = answeredModel('first', 2);
    const second = answeredModel('second', 2);
    const firstSelection = composeSteeredInterviewRound(
      first.model.getSession(first.scope)!,
      rules,
      [candidate],
      [candidate.id],
    );
    const secondSelection = composeSteeredInterviewRound(
      second.model.getSession(second.scope)!,
      rules,
      [candidate],
      [candidate.id],
    );
    expect(firstSelection.triggers[0]?.questionNumber).toBe(1);
    expect(secondSelection.triggers[0]?.questionNumber).toBe(1);
    expect(firstSelection.triggers[0]?.answerRef).toBe('answer-ref-one');
    expect(secondSelection.triggers[0]?.answerRef).toBe('answer-ref-one');
    expect(first.model.getSession(first.scope)?.rounds).toHaveLength(1);
    expect(second.model.getSession(second.scope)?.rounds).toHaveLength(1);
  });
});
