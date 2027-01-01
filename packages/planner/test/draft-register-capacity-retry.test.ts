import { describe, expect, it } from 'vitest';
import { assembleDraftRegister } from '../src/assemble-draft-register.js';
import {
  reviseDraftFromAnswer,
  type AcceptedAnswerCommand,
  type AnswerDraftHistory,
} from '../src/answer-draft-revision.js';
import { PlannerInputError, parsePlannerCommand, parsePreviewText } from '../src/contract.js';

function parseAnswer(source: string): AcceptedAnswerCommand {
  const parsed = parsePlannerCommand(source);
  if (parsed.kind !== 'answer_choices' && parsed.kind !== 'answer_text') {
    throw new Error(`expected answer command, got ${parsed.kind}`);
  }
  return parsed;
}

function makeStatement(index: number, source: string) {
  return {
    id: `req-${index}`,
    statement: `S${index}`,
    source,
    status: (index % 2 === 0 ? 'proposed' : 'decided') as 'decided' | 'proposed',
  };
}

function makeStatements(count: number, source: string) {
  return Array.from({ length: count }, (_, idx) => makeStatement(idx + 1, source));
}

function makeInitialHistory(sessionKey: string, count: number): AnswerDraftHistory {
  const statements = makeStatements(count, 'init');
  const assembled = assembleDraftRegister({
    summary: `Initial ${count}`,
    statements,
    assumptions: [],
    openQuestions: [],
  });
  const firstKey = assembled.requirements[0]!.key;
  const lastKey = assembled.requirements[assembled.requirements.length - 1]!.key;
  const sealed = parsePreviewText(
    JSON.stringify({
      schema: 'ctr.planner.preview/v1',
      summary: assembled.summary,
      requirements: assembled.requirements,
      items: [
        { key: 'TASK-01', title: 'Old ref', body: '', requirements: [firstKey] },
        { key: 'TASK-02', title: 'New ref', body: '', requirements: [lastKey] },
      ],
      assumptions: [],
      openQuestions: [],
    }),
  );
  return {
    sessionKey,
    version: 1,
    identities: assembled.identities,
    versions: [
      {
        sessionKey,
        version: 1,
        answerRef: null,
        answerFingerprint: null,
        canonicalJson: sealed.canonicalJson,
        hash: sealed.hash,
      },
    ],
  };
}

function expectPlannerError(fn: () => unknown, reason: PlannerInputError['reason']) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(PlannerInputError);
    expect((error as PlannerInputError).reason).toBe(reason);
    return;
  }
  throw new Error(`expected PlannerInputError(${reason})`);
}

describe('draft register capacity boundary and retry', () => {
  it('enforces the 100 active requirement limit without reusing retired keys across retry and replay', () => {
    const answer100 = parseAnswer('/answer 1A');
    const answer101 = parseAnswer('/answer 2 replace second requirement with new requirement');

    // Version 1: 99 active requirements (REQ-01..REQ-99)
    const at99 = makeInitialHistory('session-cap', 99);
    const v1Snapshot = structuredClone(at99);
    const v1Parsed = parsePreviewText(at99.versions[0]!.canonicalJson);
    expect(v1Parsed.document.requirements).toHaveLength(99);
    expect(v1Parsed.document.requirements[0]?.key).toBe('REQ-01');
    expect(v1Parsed.document.requirements[98]?.key).toBe('REQ-99');
    expect(v1Parsed.document.items.map((item) => item.requirements)).toEqual([
      ['REQ-01'],
      ['REQ-99'],
    ]);

    // Version 2: advance to 100 active requirements (REQ-01..REQ-100)
    const at100 = reviseDraftFromAnswer({
      previous: at99,
      expectedPreviousVersion: 1,
      answer: { sessionKey: 'session-cap', ref: 'answer-100', command: answer100 },
      revision: {
        summary: 'At 100',
        statements: makeStatements(100, 'a100'),
        tasks: [
          { key: 'TASK-01', title: 'Old ref', body: '', requirementIds: ['req-1'] },
          { key: 'TASK-02', title: 'New ref', body: '', requirementIds: ['req-100'] },
        ],
        assumptions: [],
        openQuestions: [],
      },
    });
    const at100Snapshot = structuredClone(at100);
    expect(at100.version).toBe(2);
    expect(at100.versions).toHaveLength(2);
    expect(at100.identities).toHaveLength(100);
    expect(at100.current.document.requirements).toHaveLength(100);
    expect(at100.current.document.requirements[99]?.key).toBe('REQ-100');
    expect(at100.current.document.items.map((item) => item.requirements)).toEqual([
      ['REQ-01'],
      ['REQ-100'],
    ]);

    // assembleDraftRegister itself accepts 101 active statements and emits REQ-101.
    const raw101 = assembleDraftRegister({
      summary: 'Over preview limit',
      statements: makeStatements(101, 'a101'),
      assumptions: [],
      openQuestions: [],
      priorIdentities: at100.identities,
    });
    expect(raw101.requirements).toHaveLength(101);
    expect(raw101.requirements[100]?.key).toBe('REQ-101');

    // Submitting 101 active requirements through reviseDraftFromAnswer fails at parsePreviewText.
    expectPlannerError(
      () =>
        reviseDraftFromAnswer({
          previous: at100,
          expectedPreviousVersion: 2,
          answer: { sessionKey: 'session-cap', ref: 'answer-101', command: answer101 },
          revision: {
            summary: 'Over limit',
            statements: makeStatements(101, 'a101'),
            tasks: [
              { key: 'TASK-01', title: 'Old ref', body: '', requirementIds: ['req-1'] },
              { key: 'TASK-02', title: 'New ref', body: '', requirementIds: ['req-101'] },
            ],
            assumptions: [],
            openQuestions: [],
          },
        }),
      'shape',
    );

    // Rejection leaves previous canonical documents, identity inventory, and version unchanged.
    expect(at100).toEqual(at100Snapshot);
    expect(at99).toEqual(v1Snapshot);
    expect(at100.versions.some((entry) => entry.answerRef === 'answer-101')).toBe(false);

    // Retry with the same answer reference after retiring req-2, keeping 100 active requirements.
    const retryStatements = [...makeStatements(101, 'a101')].filter((item) => item.id !== 'req-2');
    const retryInput = {
      previous: at100,
      expectedPreviousVersion: 2,
      answer: { sessionKey: 'session-cap', ref: 'answer-101', command: answer101 },
      revision: {
        summary: 'Retired req-2 and added req-101',
        statements: retryStatements,
        tasks: [
          { key: 'TASK-01', title: 'Old ref', body: '', requirementIds: ['req-1'] },
          { key: 'TASK-02', title: 'Boundary ref', body: '', requirementIds: ['req-100'] },
          { key: 'TASK-03', title: 'Three-digit ref', body: '', requirementIds: ['req-101'] },
        ],
        assumptions: [],
        openQuestions: [],
      },
    };
    const retried = reviseDraftFromAnswer(retryInput);
    expect(retried.version).toBe(3);
    expect(retried.versions).toHaveLength(3);
    expect(retried).not.toHaveProperty('approved');

    // Active count is 100; lifetime identity inventory retains retired REQ-02 and advances to REQ-101.
    const activeKeys = retried.current.document.requirements.map((item) => item.key);
    expect(activeKeys).toHaveLength(100);
    expect(activeKeys).not.toContain('REQ-02');
    expect(activeKeys).toContain('REQ-01');
    expect(activeKeys).toContain('REQ-100');
    expect(activeKeys).toContain('REQ-101');
    expect(retried.identities).toHaveLength(101);
    expect(retried.identities).toContainEqual({ id: 'req-2', key: 'REQ-02' });
    expect(retried.identities).toContainEqual({ id: 'req-101', key: 'REQ-101' });

    // Every task reference resolves to an active requirement key.
    const activeKeySet = new Set(activeKeys);
    for (const item of retried.current.document.items) {
      for (const reqKey of item.requirements) {
        expect(activeKeySet.has(reqKey)).toBe(true);
      }
    }
    expect(retried.current.document.items.map((item) => item.requirements)).toEqual([
      ['REQ-01'],
      ['REQ-100'],
      ['REQ-101'],
    ]);

    // Replay the accepted answer (exact and key-reordered) and verify idempotence.
    const exactReplay = reviseDraftFromAnswer({
      ...retryInput,
      previous: retried,
      expectedPreviousVersion: 3,
    });
    expect(exactReplay).toEqual(retried);

    const reorderedReplay = reviseDraftFromAnswer({
      previous: retried,
      expectedPreviousVersion: 3,
      answer: {
        ref: 'answer-101',
        sessionKey: 'session-cap',
        command: {
          text: answer101.kind === 'answer_text' ? answer101.text : '',
          question: answer101.kind === 'answer_text' ? answer101.question : 0,
          kind: 'answer_text',
        },
      },
      revision: {
        openQuestions: retryInput.revision.openQuestions,
        assumptions: retryInput.revision.assumptions,
        tasks: retryInput.revision.tasks,
        statements: retryInput.revision.statements,
        summary: retryInput.revision.summary,
      },
    });
    expect(reorderedReplay).toEqual(retried);

    // Older documents stay readable and keep their exact original seals and contents.
    const oldV1 = parsePreviewText(retried.versions[0]!.canonicalJson);
    expect(oldV1.canonicalJson).toBe(v1Snapshot.versions[0]!.canonicalJson);
    expect(oldV1.hash).toBe(v1Snapshot.versions[0]!.hash);
    expect(oldV1.document.requirements).toHaveLength(99);
    expect(oldV1.document.requirements[98]?.key).toBe('REQ-99');
    expect(oldV1.document.items.map((item) => item.requirements)).toEqual([['REQ-01'], ['REQ-99']]);

    const oldV2 = parsePreviewText(retried.versions[1]!.canonicalJson);
    expect(oldV2.canonicalJson).toBe(at100Snapshot.versions[1]!.canonicalJson);
    expect(oldV2.hash).toBe(at100Snapshot.versions[1]!.hash);
    expect(oldV2.document.requirements).toHaveLength(100);
    expect(oldV2.document.requirements.map((item) => item.key)).toContain('REQ-02');
    expect(oldV2.document.requirements.map((item) => item.key)).toContain('REQ-100');
    expect(oldV2.document.items.map((item) => item.requirements)).toEqual([
      ['REQ-01'],
      ['REQ-100'],
    ]);
  });

  it('rejects a task referencing a retired requirement identity without mutating history', () => {
    const at100 = makeInitialHistory('session-retired-ref', 100);
    const snapshot = structuredClone(at100);
    const answer = parseAnswer('/answer 3A');
    const retryStatements = [...makeStatements(101, 'a101')].filter((item) => item.id !== 'req-2');

    expectPlannerError(
      () =>
        reviseDraftFromAnswer({
          previous: at100,
          expectedPreviousVersion: 1,
          answer: { sessionKey: 'session-retired-ref', ref: 'answer-retired', command: answer },
          revision: {
            summary: 'Stale task reference',
            statements: retryStatements,
            tasks: [
              { key: 'TASK-01', title: 'Retired ref', body: '', requirementIds: ['req-2'] },
              { key: 'TASK-02', title: 'New ref', body: '', requirementIds: ['req-101'] },
            ],
            assumptions: [],
            openQuestions: [],
          },
        }),
      'references',
    );

    expect(at100).toEqual(snapshot);
  });
});
