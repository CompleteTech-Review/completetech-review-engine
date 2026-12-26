import { describe, expect, it } from 'vitest';
import { createPlanningInterviewModel } from '../src/index.js';

const scope = { tenantId: 'team-a', repositoryId: 'catalog', sessionKey: 'search' };
const specialist = { specialistId: 'design', reason: 'Clarify search behavior.' };
const question = { number: 1, specialistId: 'design', prompt: 'Which filters are needed?' };

function setup(roundLimit = 2) {
  const model = createPlanningInterviewModel();
  model.startSession(scope, roundLimit);
  model.engageSpecialist(scope, specialist);
  return model;
}

describe('planning interview lifecycle', () => {
  it('scopes session keys to the tenant and repository', () => {
    const model = setup();
    const otherRepository = { ...scope, repositoryId: 'inventory' };
    const otherTenant = { ...scope, tenantId: 'team-b' };
    const original = model.getSession(scope);

    expect(() => model.startSession({ ...scope }, 1)).toThrow();
    expect(model.getSession(scope)).toEqual(original);
    expect(model.getSession(otherRepository)).toBeUndefined();
    expect(model.getSession(otherTenant)).toBeUndefined();

    model.startSession(otherRepository, 1);
    model.startSession(otherTenant, 3);
    expect(model.getSession(otherRepository)).toMatchObject({
      ...otherRepository,
      roundLimit: 1,
      engagements: [],
    });
    expect(model.getSession(otherTenant)).toMatchObject({
      ...otherTenant,
      roundLimit: 3,
      engagements: [],
    });
    expect(model.getSession(scope)).toEqual(original);
  });

  it('rejects invalid round limits without reserving the session key', () => {
    const model = createPlanningInterviewModel();
    for (const limit of [0, -1, 1.5, Infinity, NaN]) {
      expect(() => model.startSession(scope, limit)).toThrow();
      expect(model.getSession(scope)).toBeUndefined();
    }
    expect(model.startSession(scope, 1)).toMatchObject({ roundLimit: 1 });
  });

  it('retains specialist provenance and rejects blank or repeated engagements', () => {
    const model = setup();
    expect(() =>
      model.engageSpecialist(scope, { specialistId: 'accessibility', reason: '  ' }),
    ).toThrow();
    expect(() =>
      model.engageSpecialist(scope, { ...specialist, reason: 'A second engagement.' }),
    ).toThrow();
    expect(model.getSession(scope)?.engagements).toEqual([specialist]);
  });

  it('opens sequential bounded rounds with valid questions from engaged specialists', () => {
    const model = setup();
    const initial = model.getSession(scope);
    const nextQuestions = [2, 3, 4].map((number) => ({ ...question, number }));

    for (const questions of [
      [],
      [question, ...nextQuestions],
      [{ ...question, specialistId: 'unknown' }],
      [{ ...question, prompt: '  ' }],
      [{ ...question, number: 0 }],
      [question, question],
    ]) {
      expect(() => model.openRound(scope, questions)).toThrow();
      expect(model.getSession(scope)).toEqual(initial);
    }

    model.openRound(scope, [question]);
    model.recordAnswer(scope, { questionNumber: 1, text: 'Filter by category.' });
    const firstRound = model.getSession(scope);
    expect(() => model.openRound(scope, [question])).toThrow();
    expect(model.getSession(scope)).toEqual(firstRound);

    const secondRound = model.openRound(scope, nextQuestions);
    expect(secondRound.rounds).toEqual([
      { number: 1, questions: [question] },
      { number: 2, questions: nextQuestions },
    ]);
    for (const questionNumber of [2, 3, 4]) {
      model.recordAnswer(scope, { questionNumber, text: 'Use existing categories.' });
    }
    const atLimit = model.getSession(scope);
    expect(atLimit?.status).toBe('interviewing');
    expect(() => model.openRound(scope, [{ ...question, number: 5 }])).toThrow();
    expect(model.getSession(scope)).toEqual(atLimit);
    expect(model.finishInterview(scope).status).toBe('interview_complete');
  });

  it('records answers against a question in the same session exactly once', () => {
    const model = setup();
    const otherSession = { ...scope, sessionKey: 'browse' };
    model.startSession(otherSession, 1);
    model.openRound(scope, [question]);
    const answer = { questionNumber: 1, text: 'Filter by category.' };

    expect(() => model.recordAnswer(otherSession, answer)).toThrow();
    expect(() => model.recordAnswer(scope, { ...answer, questionNumber: 2 })).toThrow();
    expect(model.getSession(otherSession)?.answers).toEqual([]);
    expect(model.getSession(scope)?.answers).toEqual([]);

    model.recordAnswer(scope, answer);
    expect(() => model.recordAnswer(scope, { ...answer, text: 'Different answer.' })).toThrow();
    expect(model.getSession(scope)?.answers).toEqual([answer]);
  });

  it('does not reopen an interview completed while copying a question', () => {
    const model = setup();
    const input = {
      ...question,
      get prompt() {
        model.finishInterview(scope);
        return question.prompt;
      },
    };
    expect(() => model.openRound(scope, [input])).toThrow();
    expect(model.getSession(scope)).toMatchObject({ status: 'interview_complete', rounds: [] });
  });

  it('validates against rounds opened while copying a question', () => {
    const model = setup(1);
    const input = {
      ...question,
      get prompt() {
        model.openRound(scope, [question]);
        return question.prompt;
      },
    };
    expect(() => model.openRound(scope, [input])).toThrow();
    expect(model.getSession(scope)?.rounds).toEqual([{ number: 1, questions: [question] }]);
  });

  it('rejects a question array that grows beyond the cap during copying', () => {
    const model = setup();
    const input = [
      {
        ...question,
        get prompt() {
          input.push(...[2, 3, 4].map((number) => ({ ...question, number })));
          return question.prompt;
        },
      },
    ];
    expect(() => model.openRound(scope, input)).toThrow();
    expect(model.getSession(scope)?.rounds).toEqual([]);
  });

  it('keeps payload getters from redirecting updates to another repository', () => {
    const model = createPlanningInterviewModel();
    const other = { ...scope, repositoryId: 'inventory' };
    model.startSession(scope, 2);
    model.startSession(other, 2);
    const mutableScope = { ...scope };
    const redirect = () => {
      mutableScope.repositoryId = other.repositoryId;
    };

    model.engageSpecialist(mutableScope, {
      specialistId: specialist.specialistId,
      get reason() {
        redirect();
        return specialist.reason;
      },
    });
    expect(model.getSession(scope)?.engagements).toEqual([specialist]);
    expect(model.getSession(other)?.engagements).toEqual([]);

    model.engageSpecialist(other, specialist);
    mutableScope.repositoryId = scope.repositoryId;
    model.openRound(mutableScope, [
      {
        ...question,
        get prompt() {
          redirect();
          return question.prompt;
        },
      },
    ]);
    expect(model.getSession(scope)?.rounds).toEqual([{ number: 1, questions: [question] }]);
    expect(model.getSession(other)?.rounds).toEqual([]);

    model.openRound(other, [question]);
    mutableScope.repositoryId = scope.repositoryId;
    const answer = { questionNumber: 1, text: 'Filter by category.' };
    model.recordAnswer(mutableScope, {
      questionNumber: answer.questionNumber,
      get text() {
        redirect();
        return answer.text;
      },
    });
    expect(model.getSession(scope)?.answers).toEqual([answer]);
    expect(model.getSession(other)?.answers).toEqual([]);
  });

  it('allows explicit early completion and rejects further changes', () => {
    const model = setup();
    model.openRound(scope, [question]);
    const answer = { questionNumber: 1, text: 'Filter by category.' };
    model.recordAnswer(scope, answer);
    const finished = model.finishInterview(scope);
    expect(finished.status).toBe('interview_complete');
    expect(finished.rounds).toHaveLength(1);

    expect(() => model.openRound(scope, [{ ...question, number: 2 }])).toThrow();
    expect(() => model.recordAnswer(scope, answer)).toThrow();
    expect(() =>
      model.engageSpecialist(scope, { specialistId: 'accessibility', reason: 'Check labels.' }),
    ).toThrow();
    expect(model.getSession(scope)).toEqual(finished);
  });

  it('keeps snapshots stable and owns its input data', () => {
    const model = createPlanningInterviewModel();
    const inputScope = { ...scope };
    const inputSpecialist = { ...specialist };
    const inputQuestions = [{ ...question }];
    const inputAnswer = { questionNumber: 1, text: 'Filter by category.' };

    const initial = model.startSession(inputScope, 2);
    model.engageSpecialist(inputScope, inputSpecialist);
    const opened = model.openRound(inputScope, inputQuestions);
    model.recordAnswer(inputScope, inputAnswer);

    inputScope.repositoryId = 'changed';
    inputSpecialist.reason = 'Changed';
    inputQuestions[0]!.prompt = 'Changed';
    inputQuestions.push({ ...question, number: 2 });
    inputAnswer.text = 'Changed';

    expect(initial).toMatchObject({ ...scope, rounds: [], answers: [], engagements: [] });
    expect(opened.rounds).toEqual([{ number: 1, questions: [question] }]);
    expect(opened.answers).toEqual([]);
    expect(model.getSession(scope)).toMatchObject({
      ...scope,
      engagements: [specialist],
      rounds: [{ number: 1, questions: [question] }],
      answers: [{ questionNumber: 1, text: 'Filter by category.' }],
    });
    expect(Object.isFrozen(opened.rounds[0]?.questions[0])).toBe(true);
  });
});
