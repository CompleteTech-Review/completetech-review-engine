import { describe, expect, it } from 'vitest';
import {
  BROWSER_OPERATION_FLAG_CONFLICTS_VERSION,
  checkBrowserOperationFlagConflicts,
  type BrowserOperationFlagConflictsInput,
} from '../src/browser-operation-flag-conflicts.js';

const sourceA = { repository: 'repo', revision: 'rev-1', path: 'src/a.ts', line: 12 };
const sourceB = { repository: 'repo', revision: 'rev-1', path: 'src/b.ts', line: 34 };
const sourceC = { repository: 'repo', revision: 'rev-1', path: 'src/c.ts', line: 56 };

const usage = (feature: string, source = sourceA) => ({ feature, source: { ...source } });

const target1 = { browser: 'chromium', version: '130' };
const target2 = { browser: 'chromium', version: '131' };

const run = (input: BrowserOperationFlagConflictsInput) =>
  checkBrowserOperationFlagConflicts(input);
const runUnsafe = (input: unknown) =>
  checkBrowserOperationFlagConflicts(input as BrowserOperationFlagConflictsInput);

describe('offline browser operation flag conflicts', () => {
  it('detects opposite required flag values within one conjunction on the same target and table revision', () => {
    const result = run({
      operations: [
        {
          id: 'op.checkout',
          conjunctions: [
            {
              id: 'primary',
              requirements: [usage('api.one', sourceA), usage('api.two', sourceB)],
            },
          ],
        },
      ],
      targets: [target1],
      table: {
        revision: 'tbl-1',
        entries: [
          {
            feature: 'api.one',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: true }],
          },
          {
            feature: 'api.two',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: false }],
          },
        ],
      },
    });

    expect(result.provenance).toEqual({
      validatorVersion: BROWSER_OPERATION_FLAG_CONFLICTS_VERSION,
      checkVersion: '1.0.0',
      tableRevision: 'tbl-1',
      evidenceLevel: 'static_tool',
    });

    const op = result.operations[0]!;
    expect(op.targets).toEqual([
      {
        target: target1,
        status: 'conflict',
        compatibleConjunctionIds: [],
        conflictingConjunctionIds: ['primary'],
        unknownConjunctionIds: [],
      },
    ]);
    expect(op.conjunctions[0]!.targets[0]).toEqual({
      target: target1,
      status: 'conflict',
      tableRevision: 'tbl-1',
      conflicts: [
        {
          flag: 'exp-flag',
          target: target1,
          tableRevision: 'tbl-1',
          requiredValues: [false, true],
          contributors: [
            { feature: 'api.one', source: sourceA, value: true, support: 'supported' },
            { feature: 'api.two', source: sourceB, value: false, support: 'supported' },
          ],
        },
      ],
      missingEvidence: [],
    });
  });

  it('reports compatible when features require identical flag values', () => {
    const result = run({
      operations: [
        {
          id: 'op.sync',
          conjunctions: [
            {
              id: 'primary',
              requirements: [usage('api.one', sourceA), usage('api.two', sourceB)],
            },
          ],
        },
      ],
      targets: [target1],
      table: {
        revision: 'tbl-2',
        entries: [
          {
            feature: 'api.one',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: 'enabled' }],
          },
          {
            feature: 'api.two',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: 'enabled' }],
          },
        ],
      },
    });

    expect(result.operations[0]!.targets[0]).toMatchObject({
      status: 'compatible',
      compatibleConjunctionIds: ['primary'],
      conflictingConjunctionIds: [],
      unknownConjunctionIds: [],
    });
    expect(result.operations[0]!.conjunctions[0]!.targets[0]).toEqual({
      target: target1,
      status: 'compatible',
      tableRevision: 'tbl-2',
      conflicts: [],
      missingEvidence: [],
    });
  });

  it('does not combine flag requirements across separate browser versions', () => {
    const result = run({
      operations: [
        {
          id: 'op.split-versions',
          conjunctions: [
            {
              id: 'primary',
              requirements: [usage('api.one', sourceA), usage('api.two', sourceB)],
            },
          ],
        },
      ],
      targets: [target1, target2],
      table: {
        revision: 'tbl-3',
        entries: [
          {
            feature: 'api.one',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: true }],
          },
          {
            feature: 'api.two',
            ...target1,
            support: 'supported',
            flagRequirements: [],
          },
          {
            feature: 'api.one',
            ...target2,
            support: 'supported',
            flagRequirements: [],
          },
          {
            feature: 'api.two',
            ...target2,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: false }],
          },
        ],
      },
    });

    expect(result.operations[0]!.targets.map((item) => item.status)).toEqual([
      'compatible',
      'compatible',
    ]);
    expect(
      result.operations[0]!.conjunctions[0]!.targets.every((t) => t.conflicts.length === 0),
    ).toBe(true);
  });

  it('does not combine flag requirements across unrelated operations', () => {
    const result = run({
      operations: [
        {
          id: 'op.first',
          conjunctions: [{ id: 'c1', requirements: [usage('api.one', sourceA)] }],
        },
        {
          id: 'op.second',
          conjunctions: [{ id: 'c1', requirements: [usage('api.two', sourceB)] }],
        },
      ],
      targets: [target1],
      table: {
        revision: 'tbl-4',
        entries: [
          {
            feature: 'api.one',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: true }],
          },
          {
            feature: 'api.two',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: false }],
          },
        ],
      },
    });

    expect(result.operations.map((op) => op.targets[0]!.status)).toEqual([
      'compatible',
      'compatible',
    ]);
  });

  it('treats an alternative conjunction with no conflict as compatible at the operation level', () => {
    const result = run({
      operations: [
        {
          id: 'op.fallback',
          conjunctions: [
            {
              id: 'conflicting-path',
              requirements: [usage('api.one', sourceA), usage('api.two', sourceB)],
            },
            {
              id: 'clean-path',
              requirements: [usage('api.one', sourceA), usage('api.three', sourceC)],
            },
          ],
        },
      ],
      targets: [target1],
      table: {
        revision: 'tbl-5',
        entries: [
          {
            feature: 'api.one',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: true }],
          },
          {
            feature: 'api.two',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: false }],
          },
          {
            feature: 'api.three',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: true }],
          },
        ],
      },
    });

    const op = result.operations[0]!;
    expect(op.conjunctions.map((c) => c.targets[0]!.status)).toEqual(['conflict', 'compatible']);
    expect(op.targets[0]).toEqual({
      target: target1,
      status: 'compatible',
      compatibleConjunctionIds: ['clean-path'],
      conflictingConjunctionIds: ['conflicting-path'],
      unknownConjunctionIds: [],
    });
  });

  it('distinguishes partial support from demonstrated incompatibility and still surfaces flag conflicts', () => {
    const partialOnly = run({
      operations: [
        {
          id: 'op.partial',
          conjunctions: [
            { id: 'c1', requirements: [usage('api.partial', sourceA), usage('api.ok', sourceB)] },
          ],
        },
      ],
      targets: [target1],
      table: {
        revision: 'tbl-6',
        entries: [
          {
            feature: 'api.partial',
            ...target1,
            support: 'partial',
            flagRequirements: [{ name: 'exp-flag', value: true }],
          },
          {
            feature: 'api.ok',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: true }],
          },
        ],
      },
    });

    expect(partialOnly.operations[0]!.conjunctions[0]!.targets[0]).toMatchObject({
      status: 'unknown',
      conflicts: [],
      missingEvidence: [
        {
          feature: 'api.partial',
          source: sourceA,
          target: target1,
          tableRevision: 'tbl-6',
          reason: 'table-partial',
          opaqueFlags: [],
        },
      ],
    });

    const partialConflict = run({
      operations: [
        {
          id: 'op.partial-conflict',
          conjunctions: [
            { id: 'c1', requirements: [usage('api.partial', sourceA), usage('api.ok', sourceB)] },
          ],
        },
      ],
      targets: [target1],
      table: {
        revision: 'tbl-6',
        entries: [
          {
            feature: 'api.partial',
            ...target1,
            support: 'partial',
            flagRequirements: [{ name: 'exp-flag', value: true }],
          },
          {
            feature: 'api.ok',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: false }],
          },
        ],
      },
    });

    expect(partialConflict.operations[0]!.conjunctions[0]!.targets[0]).toMatchObject({
      status: 'conflict',
      conflicts: [
        {
          flag: 'exp-flag',
          requiredValues: [false, true],
        },
      ],
      missingEvidence: [{ feature: 'api.partial', reason: 'table-partial' }],
    });
  });

  it('never parses opaque caniuse flag strings into assumed flag requirements', () => {
    const result = run({
      operations: [
        {
          id: 'op.opaque',
          conjunctions: [
            {
              id: 'c1',
              requirements: [usage('api.opaque-a', sourceA), usage('api.opaque-b', sourceB)],
            },
          ],
        },
      ],
      targets: [target1],
      table: {
        revision: 'tbl-7',
        entries: [
          {
            feature: 'api.opaque-a',
            ...target1,
            support: 'supported',
            flags: ['d', 'x'],
          },
          {
            feature: 'api.opaque-b',
            ...target1,
            support: 'supported',
            flags: ['n'],
          },
        ],
      },
    });

    expect(result.operations[0]!.conjunctions[0]!.targets[0]).toMatchObject({
      status: 'unknown',
      conflicts: [],
      missingEvidence: [
        {
          feature: 'api.opaque-a',
          source: sourceA,
          reason: 'missing-flag-requirements',
          opaqueFlags: ['d', 'x'],
        },
        {
          feature: 'api.opaque-b',
          source: sourceB,
          reason: 'missing-flag-requirements',
          opaqueFlags: ['n'],
        },
      ],
    });
  });

  it('distinguishes missing targets, missing table, missing revision, revision mismatch, missing entry and conflicting entries', () => {
    const missingTargets = run({
      operations: [{ id: 'op', conjunctions: [{ id: 'c', requirements: [usage('api.a')] }] }],
      targets: [],
      table: { revision: 'tbl-8', entries: [] },
    });
    expect(missingTargets.operations[0]!.conjunctions[0]!.targets[0]).toMatchObject({
      target: null,
      status: 'unknown',
      missingEvidence: [{ reason: 'missing-targets' }],
    });

    const missingTable = run({
      operations: [{ id: 'op', conjunctions: [{ id: 'c', requirements: [usage('api.a')] }] }],
      targets: [target1],
    });
    expect(missingTable.operations[0]!.conjunctions[0]!.targets[0]).toMatchObject({
      status: 'unknown',
      missingEvidence: [{ reason: 'missing-table', tableRevision: null }],
    });

    const missingRevision = run({
      operations: [{ id: 'op', conjunctions: [{ id: 'c', requirements: [usage('api.a')] }] }],
      targets: [target1],
      table: { entries: [] },
    });
    expect(missingRevision.operations[0]!.conjunctions[0]!.targets[0]).toMatchObject({
      status: 'unknown',
      missingEvidence: [{ reason: 'missing-table-revision', tableRevision: null }],
    });

    const mismatchRevision = run({
      operations: [{ id: 'op', conjunctions: [{ id: 'c', requirements: [usage('api.a')] }] }],
      targets: [target1],
      expectedTableRevision: 'tbl-expected',
      table: { revision: 'tbl-actual', entries: [] },
    });
    expect(mismatchRevision.operations[0]!.conjunctions[0]!.targets[0]).toMatchObject({
      status: 'unknown',
      missingEvidence: [{ reason: 'table-revision-mismatch', tableRevision: 'tbl-actual' }],
    });

    const missingEntry = run({
      operations: [{ id: 'op', conjunctions: [{ id: 'c', requirements: [usage('api.a')] }] }],
      targets: [target1],
      table: { revision: 'tbl-9', entries: [] },
    });
    expect(missingEntry.operations[0]!.conjunctions[0]!.targets[0]).toMatchObject({
      status: 'unknown',
      missingEvidence: [{ feature: 'api.a', reason: 'missing-entry', tableRevision: 'tbl-9' }],
    });

    const conflictingEntries = run({
      operations: [{ id: 'op', conjunctions: [{ id: 'c', requirements: [usage('api.a')] }] }],
      targets: [target1],
      table: {
        revision: 'tbl-10',
        entries: [
          {
            feature: 'api.a',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: true }],
          },
          {
            feature: 'api.a',
            ...target1,
            support: 'supported',
            flagRequirements: [{ name: 'exp-flag', value: false }],
          },
        ],
      },
    });
    expect(conflictingEntries.operations[0]!.conjunctions[0]!.targets[0]).toMatchObject({
      status: 'unknown',
      conflicts: [],
      missingEvidence: [
        { feature: 'api.a', reason: 'conflicting-entries', tableRevision: 'tbl-10' },
      ],
    });
  });

  it('rejects duplicate IDs, invalid flag entries, sparse arrays, and unsafe bounds', () => {
    const sparse = Array(1);
    const badInputs: unknown[] = [
      null,
      { operations: sparse, targets: [target1] },
      {
        operations: [
          { id: 'dup', conjunctions: [] },
          { id: 'dup', conjunctions: [] },
        ],
        targets: [target1],
      },
      {
        operations: [
          {
            id: 'op',
            conjunctions: [
              { id: 'same', requirements: [] },
              { id: 'same', requirements: [] },
            ],
          },
        ],
        targets: [target1],
      },
      {
        operations: [{ id: 'op', conjunctions: [{ id: 'c', requirements: [usage('api.a')] }] }],
        targets: [target1],
        table: {
          revision: 'tbl-bad',
          entries: [
            {
              feature: 'api.a',
              ...target1,
              support: 'supported',
              flagRequirements: [{ name: 'bad flag!', value: true }],
            },
          ],
        },
      },
      {
        operations: [{ id: 'op', conjunctions: [{ id: 'c', requirements: [usage('api.a')] }] }],
        targets: Array(1001).fill(target1),
      },
      {
        operations: [
          {
            id: 'op',
            conjunctions: [{ id: 'c', requirements: Array(1001).fill(usage('api.a')) }],
          },
        ],
        targets: [target1],
      },
    ];

    for (const input of badInputs) {
      expect(() => runUnsafe(input)).toThrow('invalid normalized input');
    }
  });
});
