import { describe, expect, it } from 'vitest';
import { parsePlannerCommand, parsePreviewText } from '../src/contract.js';
import { assembleDraftRegister } from '../src/assemble-draft-register.js';
import { reviseDraftFromAnswer } from '../src/answer-draft-revision.js';

const answerChoices = parsePlannerCommand('/answer 1A') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_choices' }
>;
const answerText = parsePlannerCommand('/answer 1 please add export') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_text' }
>;

function preview() {
  return parsePreviewText(
    JSON.stringify({
      schema: 'ctr.planner.preview/v1',
      summary: 'Initial scope',
      requirements: [
        { key: 'REQ-01', statement: 'Search', source: 'Initial interview', status: 'decided' },
        { key: 'REQ-02', statement: 'Filters', source: 'Initial interview', status: 'proposed' },
      ],
      items: [{ key: 'TASK-01', title: 'Search task', body: '', requirements: ['REQ-01'] }],
      assumptions: [],
      openQuestions: [],
    }),
  );
}

function initial() {
  const initialPreview = preview();
  const assembled = assembleDraftRegister({
    summary: initialPreview.document.summary,
    statements: [
      { id: 'search', statement: 'Search', source: 'Initial interview', status: 'decided' },
      { id: 'filters', statement: 'Filters', source: 'Initial interview', status: 'proposed' },
    ],
    assumptions: [],
    openQuestions: [],
  });
  const sealed = parsePreviewText(
    JSON.stringify({ ...initialPreview.document, requirements: assembled.requirements }),
  );
  return {
    sessionKey: 'session-a',
    version: 1,
    identities: assembled.identities,
    versions: [
      {
        sessionKey: 'session-a',
        version: 1,
        answerRef: null,
        answerFingerprint: null,
        canonicalJson: sealed.canonicalJson,
        hash: sealed.hash,
      },
    ],
  };
}

describe('reviseDraftFromAnswer', () => {
  it('revises from both parsed answer forms and preserves identities and history without approval', () => {
    const first = initial();
    const choices = reviseDraftFromAnswer({
      previous: first,
      expectedPreviousVersion: 1,
      answer: { sessionKey: 'session-a', ref: 'answer-1', command: answerChoices },
      revision: {
        summary: 'Updated scope',
        statements: [
          { id: 'search', statement: 'Search with filters', source: 'answer-1', status: 'decided' },
          { id: 'new', statement: 'Export results', source: 'answer-1', status: 'proposed' },
        ],
        tasks: [{ key: 'TASK-02', title: 'Export task', body: '', requirementIds: ['new'] }],
        assumptions: [],
        openQuestions: [],
      },
    });
    expect(choices.version).toBe(2);
    expect(choices.versions).toHaveLength(2);
    expect(choices.versions[0]).toEqual(first.versions[0]);
    expect(choices.current.document.requirements.map(({ key }) => key)).toEqual([
      'REQ-01',
      'REQ-03',
    ]);
    expect(choices.identities).toEqual([
      { id: 'search', key: 'REQ-01' },
      { id: 'filters', key: 'REQ-02' },
      { id: 'new', key: 'REQ-03' },
    ]);
    expect(choices.current.document.items[0]?.requirements).toEqual(['REQ-03']);
    expect(choices.current.hash).toMatch(/^[a-f0-9]{64}$/u);
    expect(choices).not.toHaveProperty('approved');

    const text = reviseDraftFromAnswer({
      previous: first,
      expectedPreviousVersion: 1,
      answer: { sessionKey: 'session-a', ref: 'answer-2', command: answerText },
      revision: {
        summary: 'Updated scope',
        statements: [{ id: 'search', statement: 'Search', source: 'answer-2', status: 'decided' }],
        tasks: [{ key: 'TASK-01', title: 'Search task', body: '', requirementIds: ['search'] }],
        assumptions: [],
        openQuestions: [],
      },
    });
    expect(text.version).toBe(2);
    expect(text.current.document.requirements).toHaveLength(1);
    expect(text.identities).toContainEqual({ id: 'filters', key: 'REQ-02' });

    const reintroduced = reviseDraftFromAnswer({
      previous: text,
      expectedPreviousVersion: 2,
      answer: { sessionKey: 'session-a', ref: 'answer-3', command: answerChoices },
      revision: {
        summary: 'Reintroduced scope',
        statements: [
          { id: 'filters', statement: 'Filters', source: 'answer-3', status: 'proposed' },
        ],
        tasks: [{ key: 'TASK-01', title: 'Filters task', body: '', requirementIds: ['filters'] }],
        assumptions: [],
        openQuestions: [],
      },
    });
    expect(reintroduced.current.document.requirements[0]?.key).toBe('REQ-02');
    expect(reintroduced.versions[0]).toEqual(first.versions[0]);
  });

  it('converges exact replay, rejects conflicting answer reuse and stale predecessors', () => {
    const previous = initial();
    const input = {
      previous,
      expectedPreviousVersion: 1,
      answer: { sessionKey: 'session-a', ref: 'answer-1', command: answerChoices },
      revision: {
        summary: 'Updated scope',
        statements: [
          { id: 'search', statement: 'Search', source: 'answer-1', status: 'decided' as const },
        ],
        tasks: [{ key: 'TASK-01', title: 'Search task', body: '', requirementIds: ['search'] }],
        assumptions: [],
        openQuestions: [],
      },
    };
    const once = reviseDraftFromAnswer(input);
    expect(reviseDraftFromAnswer({ ...input, previous: once, expectedPreviousVersion: 2 })).toEqual(
      once,
    );
    const reorderedReplay = reviseDraftFromAnswer({
      previous: once,
      expectedPreviousVersion: 2,
      answer: {
        sessionKey: 'session-a',
        ref: 'answer-1',
        command: { choices: answerChoices.choices, kind: 'answer_choices' },
      },
      revision: {
        tasks: input.revision.tasks,
        summary: input.revision.summary,
        statements: input.revision.statements,
        openQuestions: input.revision.openQuestions,
        assumptions: input.revision.assumptions,
      },
    });
    expect(reorderedReplay).toEqual(once);
    expect(() => reviseDraftFromAnswer({ ...input, expectedPreviousVersion: 0 })).toThrow();
    expect(() =>
      reviseDraftFromAnswer({
        ...input,
        previous: once,
        expectedPreviousVersion: 2,
        answer: { ...input.answer, command: answerText },
      }),
    ).toThrow();
    expect(() =>
      reviseDraftFromAnswer({ ...input, answer: { ...input.answer, sessionKey: 'other' } }),
    ).toThrow();
  });
});
