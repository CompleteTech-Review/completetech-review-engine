import { describe, expect, it } from 'vitest';
import {
  reviseDraftFromAnswer,
  type AnswerDraftHistory,
  type OwnedDraftVersion,
} from '../src/answer-draft-revision.js';
import { assembleDraftRegister, type DraftIdentity } from '../src/assemble-draft-register.js';
import { parsePlannerCommand, parsePreviewText } from '../src/contract.js';

const answerChoicesOne = parsePlannerCommand('/answer 1A') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_choices' }
>;
const answerTextTwo = parsePlannerCommand('/answer 2 add export and reorder') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_text' }
>;
const answerChoicesThree = parsePlannerCommand('/answer 3B') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_choices' }
>;
const answerTextFour = parsePlannerCommand('/answer 4 add audit log') as Extract<
  ReturnType<typeof parsePlannerCommand>,
  { kind: 'answer_text' }
>;

function initialHistory(extraRetired: readonly DraftIdentity[] = []): AnswerDraftHistory {
  const assembled = assembleDraftRegister({
    summary: 'Draft v1 initial scope',
    statements: [
      { id: 'search', statement: 'Full-text search', source: 'interview', status: 'decided' },
      { id: 'filters', statement: 'Facet filters', source: 'interview', status: 'proposed' },
      { id: 'audit', statement: 'Audit trail', source: 'interview', status: 'decided' },
    ],
    assumptions: ['Single tenant'],
    openQuestions: ['Retention window?'],
    priorIdentities: extraRetired,
  });
  const sealed = parsePreviewText(
    JSON.stringify({
      schema: 'ctr.planner.preview/v1',
      summary: assembled.summary,
      requirements: assembled.requirements,
      items: [
        {
          key: 'TASK-01',
          title: 'Search and filters UI',
          body: 'Build search bar and facet controls',
          requirements: [assembled.requirements[0]!.key, assembled.requirements[1]!.key],
        },
        {
          key: 'TASK-02',
          title: 'Audit trail pipeline',
          body: 'Record immutable events',
          requirements: [assembled.requirements[2]!.key],
        },
      ],
      assumptions: assembled.assumptions,
      openQuestions: assembled.openQuestions,
    }),
  );
  return {
    sessionKey: 'session-key-cont-1',
    version: 1,
    identities: assembled.identities,
    versions: [
      {
        sessionKey: 'session-key-cont-1',
        version: 1,
        answerRef: null,
        answerFingerprint: null,
        canonicalJson: sealed.canonicalJson,
        hash: sealed.hash,
      },
    ],
  };
}

function assertSealedVersionReadable(
  entry: OwnedDraftVersion,
  expected: Readonly<{
    version: number;
    canonicalJson: string;
    hash: string;
    summary: string;
    requirementKeys: readonly string[];
    taskReferences: readonly Readonly<{ key: string; requirements: readonly string[] }>[];
  }>,
) {
  expect(entry.sessionKey).toBe('session-key-cont-1');
  expect(entry.version).toBe(expected.version);
  expect(entry.canonicalJson).toBe(expected.canonicalJson);
  expect(entry.hash).toBe(expected.hash);
  const parsed = parsePreviewText(entry.canonicalJson);
  expect(parsed.canonicalJson).toBe(expected.canonicalJson);
  expect(parsed.hash).toBe(expected.hash);
  expect(parsed.document.schema).toBe('ctr.planner.preview/v1');
  expect(parsed.document.summary).toBe(expected.summary);
  expect(parsed.document.requirements.map(({ key }) => key)).toEqual(expected.requirementKeys);
  expect(parsed.document.items.map(({ key, requirements }) => ({ key, requirements }))).toEqual(
    expected.taskReferences,
  );
  for (const requirement of parsed.document.requirements) {
    expect(Object.keys(requirement).sort()).toEqual(['key', 'source', 'statement', 'status']);
  }
}

describe('draft history requirement key continuity', () => {
  it('rejects a missing retired mapping that would otherwise recycle the highest requirement number', () => {
    const v1 = initialHistory();
    const removeHighest = {
      previous: v1,
      expectedPreviousVersion: 1,
      answer: { sessionKey: 'session-key-cont-1', ref: 'ans-1', command: answerChoicesOne },
      revision: {
        summary: 'Draft v2 retires REQ-03',
        statements: [
          {
            id: 'search',
            statement: 'Full-text search',
            source: 'ans-1',
            status: 'decided' as const,
          },
          {
            id: 'filters',
            statement: 'Facet filters',
            source: 'ans-1',
            status: 'proposed' as const,
          },
        ],
        tasks: [
          {
            key: 'TASK-01',
            title: 'Search and filters UI',
            body: '',
            requirementIds: ['search', 'filters'],
          },
        ],
        assumptions: ['Single tenant'],
        openQuestions: [],
      },
    };
    const v2 = reviseDraftFromAnswer(removeHighest);
    expect(v2.current.document.requirements.map(({ key }) => key)).toEqual(['REQ-01', 'REQ-02']);
    expect(v2.identities).toEqual([
      { id: 'search', key: 'REQ-01' },
      { id: 'filters', key: 'REQ-02' },
      { id: 'audit', key: 'REQ-03' },
    ]);

    // Drop the retired REQ-03 mapping; without validation, the new statement would recycle REQ-03.
    const missingRetired: AnswerDraftHistory = {
      ...v2,
      identities: v2.identities.filter(({ key }) => key !== 'REQ-03'),
    };
    const missingRetiredSnapshot = structuredClone(missingRetired);

    expect(() =>
      reviseDraftFromAnswer({
        previous: missingRetired,
        expectedPreviousVersion: 2,
        answer: { sessionKey: 'session-key-cont-1', ref: 'ans-2', command: answerTextTwo },
        revision: {
          summary: 'Draft v3 adds export',
          statements: [
            { id: 'search', statement: 'Full-text search', source: 'ans-1', status: 'decided' },
            { id: 'filters', statement: 'Facet filters', source: 'ans-1', status: 'proposed' },
            { id: 'export', statement: 'CSV export', source: 'ans-2', status: 'decided' },
          ],
          tasks: [
            {
              key: 'TASK-01',
              title: 'Search and filters UI',
              body: '',
              requirementIds: ['search', 'filters'],
            },
            { key: 'TASK-03', title: 'CSV export', body: '', requirementIds: ['export'] },
          ],
          assumptions: ['Single tenant'],
          openQuestions: [],
        },
      }),
    ).toThrow(/incomplete prior identity history/u);
    expect(missingRetired).toEqual(missingRetiredSnapshot);

    // Must not reconstruct a missing retired identity even when prose matches v1 verbatim.
    expect(() =>
      reviseDraftFromAnswer({
        previous: missingRetired,
        expectedPreviousVersion: 2,
        answer: { sessionKey: 'session-key-cont-1', ref: 'ans-2', command: answerTextTwo },
        revision: {
          summary: 'Draft v3 with identical retired prose',
          statements: [
            { id: 'search', statement: 'Full-text search', source: 'ans-1', status: 'decided' },
            { id: 'filters', statement: 'Facet filters', source: 'ans-1', status: 'proposed' },
            { id: 'audit', statement: 'Audit trail', source: 'interview', status: 'decided' },
          ],
          tasks: [{ key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] }],
          assumptions: ['Single tenant'],
          openQuestions: [],
        },
      }),
    ).toThrow(/incomplete prior identity history/u);
    expect(missingRetired).toEqual(missingRetiredSnapshot);

    // Exact replay must also reject missing historical mappings.
    expect(() =>
      reviseDraftFromAnswer({
        ...removeHighest,
        previous: missingRetired,
        expectedPreviousVersion: 2,
      }),
    ).toThrow(/incomplete prior identity history/u);
    expect(missingRetired).toEqual(missingRetiredSnapshot);

    // Dropping an active historical key (REQ-01) is also rejected on both paths even when higher keys remain.
    const missingActive: AnswerDraftHistory = {
      ...v2,
      identities: v2.identities.filter(({ key }) => key !== 'REQ-01'),
    };
    const missingActiveSnapshot = structuredClone(missingActive);
    expect(() =>
      reviseDraftFromAnswer({
        ...removeHighest,
        previous: missingActive,
        expectedPreviousVersion: 2,
      }),
    ).toThrow(/incomplete prior identity history/u);
    expect(() =>
      reviseDraftFromAnswer({
        previous: missingActive,
        expectedPreviousVersion: 2,
        answer: { sessionKey: 'session-key-cont-1', ref: 'ans-2', command: answerTextTwo },
        revision: {
          summary: 'Draft v3 without REQ-01 mapping',
          statements: [
            { id: 'filters', statement: 'Facet filters', source: 'ans-1', status: 'proposed' },
          ],
          tasks: [{ key: 'TASK-01', title: 'Filters UI', body: '', requirementIds: ['filters'] }],
          assumptions: ['Single tenant'],
          openQuestions: [],
        },
      }),
    ).toThrow(/incomplete prior identity history/u);
    expect(missingActive).toEqual(missingActiveSnapshot);

    // Missing a key introduced only in a middle version (v2) and retired in v3 is also rejected.
    const v3WithTransient = reviseDraftFromAnswer({
      previous: v2,
      expectedPreviousVersion: 2,
      answer: { sessionKey: 'session-key-cont-1', ref: 'ans-2', command: answerTextTwo },
      revision: {
        summary: 'Draft v3 adds transient export',
        statements: [
          { id: 'search', statement: 'Full-text search', source: 'ans-1', status: 'decided' },
          { id: 'export', statement: 'CSV export', source: 'ans-2', status: 'decided' },
        ],
        tasks: [
          { key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] },
          { key: 'TASK-03', title: 'CSV export', body: '', requirementIds: ['export'] },
        ],
        assumptions: ['Single tenant'],
        openQuestions: [],
      },
    });
    expect(v3WithTransient.current.document.requirements.map(({ key }) => key)).toEqual([
      'REQ-01',
      'REQ-04',
    ]);
    const v4RetiresTransient = reviseDraftFromAnswer({
      previous: v3WithTransient,
      expectedPreviousVersion: 3,
      answer: { sessionKey: 'session-key-cont-1', ref: 'ans-3', command: answerChoicesThree },
      revision: {
        summary: 'Draft v4 retires REQ-04',
        statements: [
          { id: 'search', statement: 'Full-text search', source: 'ans-1', status: 'decided' },
        ],
        tasks: [{ key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] }],
        assumptions: ['Single tenant'],
        openQuestions: [],
      },
    });
    const missingMiddleRetired: AnswerDraftHistory = {
      ...v4RetiresTransient,
      identities: v4RetiresTransient.identities.filter(({ key }) => key !== 'REQ-04'),
    };
    const missingMiddleSnapshot = structuredClone(missingMiddleRetired);
    expect(() =>
      reviseDraftFromAnswer({
        previous: missingMiddleRetired,
        expectedPreviousVersion: 4,
        answer: { sessionKey: 'session-key-cont-1', ref: 'ans-4', command: answerTextFour },
        revision: {
          summary: 'Draft v5 adds logging',
          statements: [
            { id: 'search', statement: 'Full-text search', source: 'ans-1', status: 'decided' },
            { id: 'logging', statement: 'Structured logs', source: 'ans-4', status: 'decided' },
          ],
          tasks: [{ key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] }],
          assumptions: ['Single tenant'],
          openQuestions: [],
        },
      }),
    ).toThrow(/incomplete prior identity history/u);
    expect(missingMiddleRetired).toEqual(missingMiddleSnapshot);
  });

  it('rejects duplicate keys and duplicate IDs on both the replay path and the new revision path', () => {
    const v1 = initialHistory();
    const step1 = {
      previous: v1,
      expectedPreviousVersion: 1,
      answer: { sessionKey: 'session-key-cont-1', ref: 'ans-1', command: answerChoicesOne },
      revision: {
        summary: 'Draft v2',
        statements: [
          {
            id: 'search',
            statement: 'Full-text search',
            source: 'ans-1',
            status: 'decided' as const,
          },
        ],
        tasks: [{ key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] }],
        assumptions: ['Single tenant'],
        openQuestions: [],
      },
    };
    const v2 = reviseDraftFromAnswer(step1);

    const duplicateCases: readonly DraftIdentity[][] = [
      [...v2.identities, { id: 'alias', key: 'REQ-02' }],
      [...v2.identities, { id: 'search', key: 'REQ-04' }],
      [...v2.identities, { id: 'search', key: 'REQ-01' }],
    ];

    for (const identities of duplicateCases) {
      const corrupted: AnswerDraftHistory = { ...v2, identities };
      const snapshot = structuredClone(corrupted);

      // Replay path must reject ambiguous identity maps before returning.
      expect(() =>
        reviseDraftFromAnswer({
          ...step1,
          previous: corrupted,
          expectedPreviousVersion: 2,
        }),
      ).toThrow(/invalid or ambiguous prior identity/u);
      expect(corrupted).toEqual(snapshot);

      // New revision path must reject ambiguous identity maps before allocating.
      expect(() =>
        reviseDraftFromAnswer({
          previous: corrupted,
          expectedPreviousVersion: 2,
          answer: { sessionKey: 'session-key-cont-1', ref: 'ans-2', command: answerTextTwo },
          revision: {
            summary: 'Draft v3',
            statements: [
              { id: 'search', statement: 'Full-text search', source: 'ans-1', status: 'decided' },
              { id: 'export', statement: 'CSV export', source: 'ans-2', status: 'decided' },
            ],
            tasks: [{ key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] }],
            assumptions: ['Single tenant'],
            openQuestions: [],
          },
        }),
      ).toThrow(/invalid or ambiguous prior identity/u);
      expect(corrupted).toEqual(snapshot);
    }
  });

  it('rejects malformed prior IDs, malformed keys, and invalid identity entries on both paths', () => {
    const v1 = initialHistory();
    const step1 = {
      previous: v1,
      expectedPreviousVersion: 1,
      answer: { sessionKey: 'session-key-cont-1', ref: 'ans-1', command: answerChoicesOne },
      revision: {
        summary: 'Draft v2',
        statements: [
          {
            id: 'search',
            statement: 'Full-text search',
            source: 'ans-1',
            status: 'decided' as const,
          },
        ],
        tasks: [{ key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] }],
        assumptions: ['Single tenant'],
        openQuestions: [],
      },
    };
    const v2 = reviseDraftFromAnswer(step1);

    const malformedIdentityLists: readonly unknown[] = [
      [...v2.identities, { id: '', key: 'REQ-04' }],
      [...v2.identities, { id: '   ', key: 'REQ-04' }],
      [...v2.identities, { id: '\t\n', key: 'REQ-04' }],
      [...v2.identities, { id: 123, key: 'REQ-04' }],
      [...v2.identities, { id: null, key: 'REQ-04' }],
      [...v2.identities, { id: undefined, key: 'REQ-04' }],
      [...v2.identities, { id: 'bad-key-zero', key: 'REQ-00' }],
      [...v2.identities, { id: 'bad-key-pad', key: 'REQ-004' }],
      [...v2.identities, { id: 'bad-key-short', key: 'REQ-4' }],
      [...v2.identities, { id: 'bad-key-overflow', key: 'REQ-1000' }],
      [...v2.identities, { id: 'bad-key-prefix', key: 'TASK-04' }],
      [...v2.identities, { id: 'bad-key-space', key: 'REQ-04 ' }],
      [...v2.identities, { id: 'bad-key-null', key: null }],
      [...v2.identities, null],
      [...v2.identities, ['extra', 'REQ-04']],
      null,
      { search: 'REQ-01' },
    ];

    for (const badIdentities of malformedIdentityLists) {
      const corrupted = {
        ...v2,
        identities: badIdentities as readonly DraftIdentity[],
      };
      const snapshot = structuredClone(corrupted);

      // Replay path
      expect(() =>
        reviseDraftFromAnswer({
          ...step1,
          previous: corrupted,
          expectedPreviousVersion: 2,
        }),
      ).toThrow(/invalid or ambiguous prior identity/u);
      expect(corrupted).toEqual(snapshot);

      // New revision path
      expect(() =>
        reviseDraftFromAnswer({
          previous: corrupted,
          expectedPreviousVersion: 2,
          answer: { sessionKey: 'session-key-cont-1', ref: 'ans-2', command: answerTextTwo },
          revision: {
            summary: 'Draft v3',
            statements: [
              { id: 'search', statement: 'Full-text search', source: 'ans-1', status: 'decided' },
            ],
            tasks: [{ key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] }],
            assumptions: ['Single tenant'],
            openQuestions: [],
          },
        }),
      ).toThrow(/invalid or ambiguous prior identity/u);
      expect(corrupted).toEqual(snapshot);
    }
  });

  it('supports a valid remove, reorder and restore sequence while preserving retired entries and readable seals', () => {
    // Include a legitimate pre-existing retired entry (REQ-05) not present in v1's document.
    const v1 = initialHistory([{ id: 'legacy-retired', key: 'REQ-05' }]);
    const v1Canonical = v1.versions[0]!.canonicalJson;
    const v1Hash = v1.versions[0]!.hash;
    expect(v1.identities).toEqual([
      { id: 'legacy-retired', key: 'REQ-05' },
      { id: 'search', key: 'REQ-06' },
      { id: 'filters', key: 'REQ-07' },
      { id: 'audit', key: 'REQ-08' },
    ]);

    // Step 1 (remove): drop filters (REQ-07) and audit (REQ-08), add export (must get REQ-09).
    const step1Input = {
      previous: v1,
      expectedPreviousVersion: 1,
      answer: { sessionKey: 'session-key-cont-1', ref: 'ans-1', command: answerChoicesOne },
      revision: {
        summary: 'Draft v2 removes filters and audit and adds export',
        statements: [
          {
            id: 'search',
            statement: 'Full-text search with ranking',
            source: 'ans-1',
            status: 'decided' as const,
          },
          { id: 'export', statement: 'CSV export', source: 'ans-1', status: 'decided' as const },
        ],
        tasks: [
          { key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] },
          { key: 'TASK-03', title: 'Export CSV', body: '', requirementIds: ['export'] },
        ],
        assumptions: ['Single tenant'],
        openQuestions: [],
      },
    };
    const v2 = reviseDraftFromAnswer(step1Input);
    const v2Canonical = v2.versions[1]!.canonicalJson;
    const v2Hash = v2.versions[1]!.hash;
    expect(v2.version).toBe(2);
    expect(v2.current.document.requirements.map(({ key }) => key)).toEqual(['REQ-06', 'REQ-09']);
    expect(v2.identities).toEqual([
      { id: 'legacy-retired', key: 'REQ-05' },
      { id: 'search', key: 'REQ-06' },
      { id: 'filters', key: 'REQ-07' },
      { id: 'audit', key: 'REQ-08' },
      { id: 'export', key: 'REQ-09' },
    ]);

    // Step 2 (reorder + restore): restore filters (REQ-07) first, put export (REQ-09) before search (REQ-06).
    const v3 = reviseDraftFromAnswer({
      previous: v2,
      expectedPreviousVersion: 2,
      answer: { sessionKey: 'session-key-cont-1', ref: 'ans-2', command: answerTextTwo },
      revision: {
        summary: 'Draft v3 restores filters and reorders requirements',
        statements: [
          {
            id: 'filters',
            statement: 'Facet filters restored with multi-select',
            source: 'ans-2',
            status: 'decided',
          },
          { id: 'export', statement: 'CSV export', source: 'ans-1', status: 'decided' },
          {
            id: 'search',
            statement: 'Full-text search with ranking',
            source: 'ans-1',
            status: 'decided',
          },
        ],
        tasks: [
          {
            key: 'TASK-04',
            title: 'Filtered export',
            body: 'Export filtered search results',
            requirementIds: ['filters', 'export'],
          },
          { key: 'TASK-01', title: 'Search UI', body: '', requirementIds: ['search'] },
        ],
        assumptions: ['Single tenant'],
        openQuestions: [],
      },
    });
    const v3Canonical = v3.versions[2]!.canonicalJson;
    const v3Hash = v3.versions[2]!.hash;
    expect(v3.version).toBe(3);
    expect(v3.current.document.requirements.map(({ key }) => key)).toEqual([
      'REQ-07',
      'REQ-09',
      'REQ-06',
    ]);
    expect(
      v3.current.document.items.map(({ key, requirements }) => ({ key, requirements })),
    ).toEqual([
      { key: 'TASK-04', requirements: ['REQ-07', 'REQ-09'] },
      { key: 'TASK-01', requirements: ['REQ-06'] },
    ]);
    // Retired entries (legacy-retired REQ-05 and audit REQ-08) stay preserved.
    expect(v3.identities).toEqual([
      { id: 'legacy-retired', key: 'REQ-05' },
      { id: 'search', key: 'REQ-06' },
      { id: 'filters', key: 'REQ-07' },
      { id: 'audit', key: 'REQ-08' },
      { id: 'export', key: 'REQ-09' },
    ]);

    // Step 3: new statement with prose identical to retired audit (REQ-08) under a new ID gets REQ-10, never REQ-08.
    const v4 = reviseDraftFromAnswer({
      previous: v3,
      expectedPreviousVersion: 3,
      answer: { sessionKey: 'session-key-cont-1', ref: 'ans-3', command: answerChoicesThree },
      revision: {
        summary: 'Draft v4 adds fresh requirement with identical prose to retired audit',
        statements: [
          {
            id: 'filters',
            statement: 'Facet filters restored with multi-select',
            source: 'ans-2',
            status: 'decided',
          },
          { id: 'audit-fresh', statement: 'Audit trail', source: 'ans-3', status: 'decided' },
        ],
        tasks: [
          { key: 'TASK-05', title: 'Fresh audit', body: '', requirementIds: ['audit-fresh'] },
        ],
        assumptions: ['Single tenant'],
        openQuestions: [],
      },
    });
    const v4Canonical = v4.versions[3]!.canonicalJson;
    const v4Hash = v4.versions[3]!.hash;
    expect(v4.current.document.requirements.map(({ key }) => key)).toEqual(['REQ-07', 'REQ-10']);
    expect(v4.current.document.items[0]?.requirements).toEqual(['REQ-10']);
    expect(v4.identities).toContainEqual({ id: 'audit', key: 'REQ-08' });
    expect(v4.identities).toContainEqual({ id: 'legacy-retired', key: 'REQ-05' });

    // Step 4: exact replay of ans-1 against v4 preserves all retired entries and returns independent identity copies.
    const replayed = reviseDraftFromAnswer({
      ...step1Input,
      previous: v4,
      expectedPreviousVersion: 4,
    });
    expect(replayed).toEqual(v4);
    expect(replayed.identities).not.toBe(v4.identities);
    for (let i = 0; i < v4.identities.length; i += 1) {
      expect(replayed.identities[i]).not.toBe(v4.identities[i]);
    }
    (v4.identities[0] as { id: string; key: string }).key = 'REQ-99';
    expect(replayed.identities[0]).toEqual({ id: 'legacy-retired', key: 'REQ-05' });
    expect(replayed).not.toHaveProperty('approved');

    // Step 5: confirm all earlier canonical bytes and task references remain readable and unchanged.
    assertSealedVersionReadable(replayed.versions[0]!, {
      version: 1,
      canonicalJson: v1Canonical,
      hash: v1Hash,
      summary: 'Draft v1 initial scope',
      requirementKeys: ['REQ-06', 'REQ-07', 'REQ-08'],
      taskReferences: [
        { key: 'TASK-01', requirements: ['REQ-06', 'REQ-07'] },
        { key: 'TASK-02', requirements: ['REQ-08'] },
      ],
    });
    assertSealedVersionReadable(replayed.versions[1]!, {
      version: 2,
      canonicalJson: v2Canonical,
      hash: v2Hash,
      summary: 'Draft v2 removes filters and audit and adds export',
      requirementKeys: ['REQ-06', 'REQ-09'],
      taskReferences: [
        { key: 'TASK-01', requirements: ['REQ-06'] },
        { key: 'TASK-03', requirements: ['REQ-09'] },
      ],
    });
    assertSealedVersionReadable(replayed.versions[2]!, {
      version: 3,
      canonicalJson: v3Canonical,
      hash: v3Hash,
      summary: 'Draft v3 restores filters and reorders requirements',
      requirementKeys: ['REQ-07', 'REQ-09', 'REQ-06'],
      taskReferences: [
        { key: 'TASK-04', requirements: ['REQ-07', 'REQ-09'] },
        { key: 'TASK-01', requirements: ['REQ-06'] },
      ],
    });
    assertSealedVersionReadable(replayed.versions[3]!, {
      version: 4,
      canonicalJson: v4Canonical,
      hash: v4Hash,
      summary: 'Draft v4 adds fresh requirement with identical prose to retired audit',
      requirementKeys: ['REQ-07', 'REQ-10'],
      taskReferences: [{ key: 'TASK-05', requirements: ['REQ-10'] }],
    });
  });
});
