import { describe, expect, it } from 'vitest';
import {
  reviseDraftFromAnswer,
  type AnswerDraftHistory,
  type OwnedDraftVersion,
} from '../src/answer-draft-revision.js';
import { assembleDraftRegister } from '../src/assemble-draft-register.js';
import { parsePlannerCommand, parsePreviewText } from '../src/contract.js';

const answerChoicesOne = parsePlannerCommand('/answer 1A') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_choices' }
>;
const answerTextTwo = parsePlannerCommand('/answer 2 add CSV export') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_text' }
>;
const answerChoicesThree = parsePlannerCommand('/answer 3B') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_choices' }
>;

function initialHistory(): AnswerDraftHistory {
  const assembled = assembleDraftRegister({
    summary: 'Draft v1 summary',
    statements: [
      { id: 'search', statement: 'Full-text search', source: 'interview', status: 'decided' },
      { id: 'filters', statement: 'Facet filters', source: 'interview', status: 'proposed' },
    ],
    assumptions: ['Single tenant'],
    openQuestions: ['Export format?'],
  });
  const sealed = parsePreviewText(
    JSON.stringify({
      schema: 'ctr.planner.preview/v1',
      summary: assembled.summary,
      requirements: assembled.requirements,
      items: [{ key: 'TASK-01', title: 'Search UI', body: '', requirements: ['REQ-01'] }],
      assumptions: assembled.assumptions,
      openQuestions: assembled.openQuestions,
    }),
  );
  return {
    sessionKey: 'session-own-1',
    version: 1,
    identities: assembled.identities,
    versions: [
      {
        sessionKey: 'session-own-1',
        version: 1,
        answerRef: null,
        answerFingerprint: null,
        canonicalJson: sealed.canonicalJson,
        hash: sealed.hash,
      },
    ],
  };
}

function assertRetainedDraft(
  entry: OwnedDraftVersion,
  expectedVersion: number,
  expectedSummary: string,
  expectedRequirementKeys: readonly string[],
) {
  expect(entry.sessionKey).toBe('session-own-1');
  expect(entry.version).toBe(expectedVersion);
  const parsed = parsePreviewText(entry.canonicalJson);
  expect(parsed.canonicalJson).toBe(entry.canonicalJson);
  expect(parsed.hash).toBe(entry.hash);
  expect(parsed.document.summary).toBe(expectedSummary);
  expect(parsed.document.requirements.map(({ key }) => key)).toEqual(expectedRequirementKeys);
  return parsed;
}

describe('draft revision history ownership', () => {
  it('returns independent version records across choice, text, and replay paths', () => {
    const v1 = initialHistory();
    const v1Snapshot = structuredClone(v1);

    const step1Input = {
      previous: v1,
      expectedPreviousVersion: 1,
      answer: { sessionKey: 'session-own-1', ref: 'ans-1', command: answerChoicesOne },
      revision: {
        summary: 'Draft v2 after choice',
        statements: [
          {
            id: 'search',
            statement: 'Full-text search with highlights',
            source: 'ans-1',
            status: 'decided' as const,
          },
        ],
        tasks: [{ key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] }],
        assumptions: ['Single tenant'],
        openQuestions: [],
      },
    };
    const v2 = reviseDraftFromAnswer(step1Input);
    expect(v2.version).toBe(2);
    expect(v2.versions).toHaveLength(2);
    expect(v2.versions[0]).not.toBe(v1.versions[0]);
    expect(v2.versions[0]).toEqual(v1Snapshot.versions[0]);

    const step2Input = {
      previous: v2,
      expectedPreviousVersion: 2,
      answer: { sessionKey: 'session-own-1', ref: 'ans-2', command: answerTextTwo },
      revision: {
        summary: 'Draft v3 after text',
        statements: [
          {
            id: 'search',
            statement: 'Full-text search with highlights',
            source: 'ans-1',
            status: 'decided' as const,
          },
          {
            id: 'export',
            statement: 'CSV export',
            source: 'ans-2',
            status: 'decided' as const,
          },
        ],
        tasks: [
          { key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] },
          { key: 'TASK-02', title: 'Export CSV', body: '', requirementIds: ['export'] },
        ],
        assumptions: ['Single tenant'],
        openQuestions: [],
      },
    };
    const v3 = reviseDraftFromAnswer(step2Input);
    expect(v3.version).toBe(3);
    expect(v3.versions).toHaveLength(3);
    for (let i = 0; i < v2.versions.length; i += 1) {
      expect(v3.versions[i]).not.toBe(v2.versions[i]);
    }
    expect(v3.identities).toEqual([
      { id: 'search', key: 'REQ-01' },
      { id: 'filters', key: 'REQ-02' },
      { id: 'export', key: 'REQ-03' },
    ]);

    const v4 = reviseDraftFromAnswer({
      previous: v3,
      expectedPreviousVersion: 3,
      answer: { sessionKey: 'session-own-1', ref: 'ans-3', command: answerChoicesThree },
      revision: {
        summary: 'Draft v4 reintroduces filters',
        statements: [
          {
            id: 'filters',
            statement: 'Facet filters enabled',
            source: 'ans-3',
            status: 'decided' as const,
          },
          {
            id: 'export',
            statement: 'CSV export',
            source: 'ans-2',
            status: 'decided' as const,
          },
        ],
        tasks: [
          { key: 'TASK-02', title: 'Export CSV', body: '', requirementIds: ['export'] },
          { key: 'TASK-03', title: 'Filters UI', body: '', requirementIds: ['filters'] },
        ],
        assumptions: ['Single tenant'],
        openQuestions: [],
      },
    });
    expect(v4.version).toBe(4);
    expect(v4.versions).toHaveLength(4);
    expect(v4.current.document.requirements.map(({ key }) => key)).toEqual(['REQ-02', 'REQ-03']);

    // Replay the old answer (ans-1) after later changes (v2 -> v3 -> v4)
    const replaySnapshot = structuredClone(v4);
    const replayed = reviseDraftFromAnswer({
      ...step1Input,
      previous: v4,
      expectedPreviousVersion: 4,
    });
    expect(replayed.version).toBe(4);
    expect(replayed.versions).toHaveLength(4);
    expect(replayed).toEqual(replaySnapshot);
    for (let i = 0; i < v4.versions.length; i += 1) {
      expect(replayed.versions[i]).not.toBe(v4.versions[i]);
    }
    expect(replayed.current.hash).toBe(v4.versions[3]!.hash);
    expect(replayed).not.toHaveProperty('approved');

    // Mutate caller-held records in v1, v2, v3, v4 and reparse replayed
    (v1.versions[0] as { canonicalJson: string; hash: string }).canonicalJson = 'corrupted';
    (v1.versions[0] as { hash: string }).hash = '0'.repeat(64);
    (v4.versions[0] as { version: number; answerRef: string | null }).version = 99;
    (v4.versions[0] as { answerRef: string | null }).answerRef = 'mutated-ref';
    (v4.versions[1] as { canonicalJson: string }).canonicalJson = 'corrupted-v2';
    (v4.versions[2] as { hash: string }).hash = 'f'.repeat(64);
    (v4.versions[3] as { sessionKey: string }).sessionKey = 'other-session';

    assertRetainedDraft(replayed.versions[0]!, 1, 'Draft v1 summary', ['REQ-01', 'REQ-02']);
    assertRetainedDraft(replayed.versions[1]!, 2, 'Draft v2 after choice', ['REQ-01']);
    assertRetainedDraft(replayed.versions[2]!, 3, 'Draft v3 after text', ['REQ-01', 'REQ-03']);
    assertRetainedDraft(replayed.versions[3]!, 4, 'Draft v4 reintroduces filters', [
      'REQ-02',
      'REQ-03',
    ]);

    // Mutate returned records independently and confirm v3 (caller-held) is unaffected
    (replayed.versions[0] as { canonicalJson: string }).canonicalJson = 'mutated-returned';
    (replayed.versions[1] as { version: number }).version = 77;
    (replayed.versions[2] as { hash: string }).hash = 'a'.repeat(64);
    (replayed.versions[3] as { answerRef: string | null }).answerRef = 'mutated-returned-ref';

    assertRetainedDraft(v3.versions[0]!, 1, 'Draft v1 summary', ['REQ-01', 'REQ-02']);
    assertRetainedDraft(v3.versions[1]!, 2, 'Draft v2 after choice', ['REQ-01']);
    assertRetainedDraft(v3.versions[2]!, 3, 'Draft v3 after text', ['REQ-01', 'REQ-03']);
  });

  it('rejects ambiguous duplicate historical answer references', () => {
    const v1 = initialHistory();
    const step1 = {
      previous: v1,
      expectedPreviousVersion: 1,
      answer: { sessionKey: 'session-own-1', ref: 'ans-1', command: answerChoicesOne },
      revision: {
        summary: 'Draft v2',
        statements: [
          { id: 'search', statement: 'Search', source: 'ans-1', status: 'decided' as const },
        ],
        tasks: [{ key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] }],
        assumptions: [],
        openQuestions: [],
      },
    };
    const v2 = reviseDraftFromAnswer(step1);

    // Same ref, same fingerprint duplicated across v2 and v3
    const duplicatedSameFingerprint: AnswerDraftHistory = {
      ...v2,
      version: 3,
      versions: [
        ...v2.versions,
        {
          ...v2.versions[1]!,
          version: 3,
        },
      ],
    };
    const dupSameSnapshot = structuredClone(duplicatedSameFingerprint);
    expect(() =>
      reviseDraftFromAnswer({
        ...step1,
        previous: duplicatedSameFingerprint,
        expectedPreviousVersion: 3,
      }),
    ).toThrow(/ambiguous/u);
    expect(duplicatedSameFingerprint).toEqual(dupSameSnapshot);

    // Same ref, first matches fingerprint and second conflicts
    const duplicatedConflictingSecond: AnswerDraftHistory = {
      ...v2,
      version: 3,
      versions: [
        ...v2.versions,
        {
          ...v2.versions[1]!,
          version: 3,
          answerFingerprint: '["conflicting"]',
        },
      ],
    };
    expect(() =>
      reviseDraftFromAnswer({
        ...step1,
        previous: duplicatedConflictingSecond,
        expectedPreviousVersion: 3,
      }),
    ).toThrow(/ambiguous/u);

    // New unrelated ref submitted against a history with duplicate refs
    expect(() =>
      reviseDraftFromAnswer({
        previous: duplicatedSameFingerprint,
        expectedPreviousVersion: 3,
        answer: { sessionKey: 'session-own-1', ref: 'ans-fresh', command: answerTextTwo },
        revision: step1.revision,
      }),
    ).toThrow(/ambiguous/u);
  });

  it('rejects conflicting duplicate references, stale predecessor, and cross-session inputs without mutating history', () => {
    const v1 = initialHistory();
    const input = {
      previous: v1,
      expectedPreviousVersion: 1,
      answer: { sessionKey: 'session-own-1', ref: 'ans-1', command: answerChoicesOne },
      revision: {
        summary: 'Draft v2',
        statements: [
          { id: 'search', statement: 'Search', source: 'ans-1', status: 'decided' as const },
        ],
        tasks: [{ key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] }],
        assumptions: [],
        openQuestions: [],
      },
    };
    const v2 = reviseDraftFromAnswer(input);
    const v2Snapshot = structuredClone(v2);

    // Conflicting duplicate reference (different command)
    expect(() =>
      reviseDraftFromAnswer({
        ...input,
        previous: v2,
        expectedPreviousVersion: 2,
        answer: { ...input.answer, command: answerTextTwo },
      }),
    ).toThrow(/conflicting answer reuse/u);
    expect(v2).toEqual(v2Snapshot);

    // Conflicting duplicate reference (different revision)
    expect(() =>
      reviseDraftFromAnswer({
        ...input,
        previous: v2,
        expectedPreviousVersion: 2,
        revision: { ...input.revision, summary: 'Tampered summary' },
      }),
    ).toThrow(/conflicting answer reuse/u);
    expect(v2).toEqual(v2Snapshot);

    // Stale predecessor
    expect(() =>
      reviseDraftFromAnswer({
        previous: v2,
        expectedPreviousVersion: 1,
        answer: { sessionKey: 'session-own-1', ref: 'ans-2', command: answerTextTwo },
        revision: input.revision,
      }),
    ).toThrow(/stale draft predecessor/u);
    expect(v2).toEqual(v2Snapshot);

    // Cross-session answer
    expect(() =>
      reviseDraftFromAnswer({
        previous: v2,
        expectedPreviousVersion: 2,
        answer: { sessionKey: 'session-other', ref: 'ans-2', command: answerTextTwo },
        revision: input.revision,
      }),
    ).toThrow(/invalid accepted answer binding/u);
    expect(v2).toEqual(v2Snapshot);

    // Cross-session retained version
    const mixedSessionHistory: AnswerDraftHistory = {
      ...v2,
      versions: [{ ...v2.versions[0]!, sessionKey: 'session-other' }, v2.versions[1]!],
    };
    const mixedSnapshot = structuredClone(mixedSessionHistory);
    expect(() =>
      reviseDraftFromAnswer({
        previous: mixedSessionHistory,
        expectedPreviousVersion: 2,
        answer: { sessionKey: 'session-own-1', ref: 'ans-2', command: answerTextTwo },
        revision: input.revision,
      }),
    ).toThrow(/invalid draft history/u);
    expect(mixedSessionHistory).toEqual(mixedSnapshot);
  });
});
