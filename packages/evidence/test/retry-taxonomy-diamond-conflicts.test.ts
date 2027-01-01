import { describe, expect, it } from 'vitest';
import {
  RETRY_TAXONOMY_DIAMOND_CONFLICTS_VERSION,
  detectRetryTaxonomyDiamondConflicts,
  type RetryTaxonomyClass,
  type RetryTaxonomyDiamondInput,
} from '../src/retry-taxonomy-diamond-conflicts.js';

const source = (path: string, line: number) => ({
  repository: 'repo',
  revision: 'rev1',
  path,
  line,
});

const makeInput = (
  classes: readonly RetryTaxonomyClass[],
  overrides: Partial<Omit<RetryTaxonomyDiamondInput, 'classes'>> = {},
): RetryTaxonomyDiamondInput => ({
  repository: 'repo',
  revision: 'rev1',
  precedenceRule: 'nearest-ancestor',
  classes,
  ...overrides,
});

describe('retry taxonomy diamond conflicts', () => {
  it('does not flag a diamond inheriting a single shared ancestor declaration', () => {
    const result = detectRetryTaxonomyDiamondConflicts(
      makeInput([
        { id: 'Base', parents: [], disposition: 'retryable', source: source('errors/base.ts', 4) },
        { id: 'Left', parents: ['Base'], source: source('errors/left.ts', 10) },
        { id: 'Right', parents: ['Base'], source: source('errors/right.ts', 12) },
        { id: 'Leaf', parents: ['Left', 'Right'], source: source('errors/leaf.ts', 20) },
      ]),
    );

    expect(result.validatorVersion).toBe(RETRY_TAXONOMY_DIAMOND_CONFLICTS_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.truncated).toBe(false);
    expect(result.diagnostics).toEqual([]);
  });

  it('deduplicates a shared ancestor reached through asymmetric paths', () => {
    const result = detectRetryTaxonomyDiamondConflicts(
      makeInput([
        { id: 'Root', parents: [], disposition: 'terminal', source: source('errors/root.ts', 2) },
        { id: 'Mid', parents: ['Root'], source: source('errors/mid.ts', 6) },
        { id: 'Short', parents: ['Root'], source: source('errors/short.ts', 8) },
        { id: 'Long', parents: ['Mid'], source: source('errors/long.ts', 10) },
        { id: 'Child', parents: ['Short', 'Long'], source: source('errors/child.ts', 14) },
      ]),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('reports ambiguous inherited dispositions for conflicting siblings with deterministic witnesses', () => {
    const result = detectRetryTaxonomyDiamondConflicts(
      makeInput([
        { id: 'Base', parents: [], source: source('errors/base.ts', 1) },
        {
          id: 'RetryableBranch',
          parents: ['Base'],
          disposition: 'retryable',
          source: source('errors/retry.ts', 5),
        },
        {
          id: 'TerminalBranch',
          parents: ['Base'],
          disposition: 'terminal',
          source: source('errors/term.ts', 7),
        },
        {
          id: 'Leaf',
          parents: ['TerminalBranch', 'RetryableBranch'],
          source: source('errors/leaf.ts', 15),
        },
      ]),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-inherited-disposition',
        classId: 'Leaf',
        distance: 1,
        retryableWitnesses: [
          {
            classId: 'RetryableBranch',
            disposition: 'retryable',
            distance: 1,
            path: ['Leaf', 'RetryableBranch'],
            source: source('errors/retry.ts', 5),
          },
        ],
        terminalWitnesses: [
          {
            classId: 'TerminalBranch',
            disposition: 'terminal',
            distance: 1,
            path: ['Leaf', 'TerminalBranch'],
            source: source('errors/term.ts', 7),
          },
        ],
        sources: [
          source('errors/leaf.ts', 15),
          source('errors/retry.ts', 5),
          source('errors/term.ts', 7),
        ],
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_TAXONOMY_DIAMOND_CONFLICTS_VERSION,
      },
    ]);
  });

  it('resolves conflict in favor of a nearer ancestor override', () => {
    const result = detectRetryTaxonomyDiamondConflicts(
      makeInput([
        {
          id: 'FarTerminal',
          parents: [],
          disposition: 'terminal',
          source: source('errors/far.ts', 3),
        },
        {
          id: 'FarBranch',
          parents: ['FarTerminal'],
          source: source('errors/far-branch.ts', 6),
        },
        {
          id: 'NearRetryable',
          parents: [],
          disposition: 'retryable',
          source: source('errors/near.ts', 9),
        },
        {
          id: 'Child',
          parents: ['FarBranch', 'NearRetryable'],
          source: source('errors/child.ts', 12),
        },
      ]),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('allows an explicit local terminal classification to override conflicting ancestors', () => {
    const result = detectRetryTaxonomyDiamondConflicts(
      makeInput([
        {
          id: 'RetryableA',
          parents: [],
          disposition: 'retryable',
          source: source('errors/a.ts', 4),
        },
        {
          id: 'TerminalB',
          parents: [],
          disposition: 'terminal',
          source: source('errors/b.ts', 8),
        },
        {
          id: 'ExplicitTerminal',
          parents: ['RetryableA', 'TerminalB'],
          disposition: 'terminal',
          source: source('errors/explicit.ts', 16),
        },
      ]),
    );

    expect(result.diagnostics).toEqual([]);
  });

  it('allows an explicit tie break to resolve conflicting siblings and flags conflicting tie breaks', () => {
    const baseClasses: RetryTaxonomyClass[] = [
      { id: 'A', parents: [], disposition: 'retryable', source: source('errors/a.ts', 1) },
      { id: 'B', parents: [], disposition: 'terminal', source: source('errors/b.ts', 2) },
      { id: 'C', parents: ['A', 'B'], source: source('errors/c.ts', 3) },
    ];

    const resolved = detectRetryTaxonomyDiamondConflicts(
      makeInput(baseClasses, {
        tieBreaks: [
          {
            classId: 'C',
            disposition: 'terminal',
            source: source('errors/tie.ts', 10),
          },
        ],
      }),
    );
    expect(resolved.diagnostics).toEqual([]);

    const conflicting = detectRetryTaxonomyDiamondConflicts(
      makeInput(baseClasses, {
        tieBreaks: [
          { classId: 'C', disposition: 'retryable', source: source('errors/tie1.ts', 10) },
          { classId: 'C', disposition: 'terminal', source: source('errors/tie2.ts', 12) },
        ],
      }),
    );
    expect(conflicting.diagnostics).toHaveLength(1);
    expect(conflicting.diagnostics[0]?.code).toBe('inconclusive');
    expect(conflicting.diagnostics[0]?.classId).toBe('C');
  });

  it('handles disconnected classes independently', () => {
    const result = detectRetryTaxonomyDiamondConflicts(
      makeInput([
        { id: 'IslandA', parents: [], disposition: 'retryable', source: source('errors/i1.ts', 1) },
        { id: 'IslandB', parents: ['IslandA'], source: source('errors/i2.ts', 2) },
        { id: 'OtherA', parents: [], disposition: 'retryable', source: source('errors/o1.ts', 3) },
        { id: 'OtherB', parents: [], disposition: 'terminal', source: source('errors/o2.ts', 4) },
        { id: 'OtherLeaf', parents: ['OtherA', 'OtherB'], source: source('errors/o3.ts', 5) },
      ]),
    );

    expect(result.diagnostics.map((d) => [d.code, d.classId])).toEqual([
      ['ambiguous-inherited-disposition', 'OtherLeaf'],
    ]);
  });

  it('produces identical output regardless of shuffled class and parent declarations', () => {
    const classesA: RetryTaxonomyClass[] = [
      { id: 'Root', parents: [], source: source('errors/root.ts', 1) },
      { id: 'R1', parents: ['Root'], disposition: 'retryable', source: source('errors/r1.ts', 2) },
      { id: 'T1', parents: ['Root'], disposition: 'terminal', source: source('errors/t1.ts', 3) },
      { id: 'M1', parents: ['R1'], source: source('errors/m1.ts', 4) },
      { id: 'M2', parents: ['T1'], source: source('errors/m2.ts', 5) },
      { id: 'Leaf', parents: ['M1', 'M2'], source: source('errors/leaf.ts', 6) },
    ];
    const classesB: RetryTaxonomyClass[] = [
      { id: 'Leaf', parents: ['M2', 'M1'], source: source('errors/leaf.ts', 6) },
      { id: 'T1', parents: ['Root'], disposition: 'terminal', source: source('errors/t1.ts', 3) },
      { id: 'M2', parents: ['T1'], source: source('errors/m2.ts', 5) },
      { id: 'Root', parents: [], source: source('errors/root.ts', 1) },
      { id: 'M1', parents: ['R1'], source: source('errors/m1.ts', 4) },
      { id: 'R1', parents: ['Root'], disposition: 'retryable', source: source('errors/r1.ts', 2) },
    ];

    const inputA = makeInput(classesA);
    const inputB = makeInput(classesB);
    const snapshotA = structuredClone(inputA);
    const snapshotB = structuredClone(inputB);

    const resA = detectRetryTaxonomyDiamondConflicts(inputA);
    const resB = detectRetryTaxonomyDiamondConflicts(inputB);

    expect(resA).toEqual(resB);
    expect(resA.diagnostics[0]?.code).toBe('ambiguous-inherited-disposition');
    expect(resA.diagnostics[0]?.distance).toBe(2);
    expect(inputA).toEqual(snapshotA);
    expect(inputB).toEqual(snapshotB);
  });

  it('keeps missing parents inconclusive instead of resolving partial ancestry', () => {
    const result = detectRetryTaxonomyDiamondConflicts(
      makeInput([
        {
          id: 'Known',
          parents: [],
          disposition: 'retryable',
          source: source('errors/known.ts', 1),
        },
        {
          id: 'Child',
          parents: ['Known', 'MissingParent'],
          source: source('errors/child.ts', 4),
        },
      ]),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'missing-parent',
      classId: 'Child',
      relatedClassIds: ['MissingParent'],
      evidenceLevel: 'static_tool',
    });
  });

  it('keeps cycles and self-loops inconclusive', () => {
    const result = detectRetryTaxonomyDiamondConflicts(
      makeInput([
        { id: 'A', parents: ['B'], disposition: 'retryable', source: source('errors/a.ts', 1) },
        { id: 'B', parents: ['A'], disposition: 'terminal', source: source('errors/b.ts', 2) },
        { id: 'Self', parents: ['Self'], source: source('errors/self.ts', 3) },
      ]),
    );

    expect(result.diagnostics.map((d) => [d.code, d.classId])).toEqual([
      ['inheritance-cycle', 'A'],
      ['inheritance-cycle', 'B'],
      ['inheritance-cycle', 'Self'],
    ]);
  });

  it('keeps unsupported precedence rules inconclusive without guessing inheritance order', () => {
    const result = detectRetryTaxonomyDiamondConflicts(
      makeInput(
        [
          { id: 'A', parents: [], disposition: 'retryable', source: source('errors/a.ts', 1) },
          { id: 'B', parents: [], disposition: 'terminal', source: source('errors/b.ts', 2) },
          { id: 'C', parents: ['A', 'B'], source: source('errors/c.ts', 3) },
        ],
        { precedenceRule: 'c3-linearization' },
      ),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'unsupported-precedence-rule',
        classId: 'taxonomy',
        sources: [],
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_TAXONOMY_DIAMOND_CONFLICTS_VERSION,
      },
    ]);
  });

  it('keeps classes with unknown local or nearest ancestor disposition inconclusive', () => {
    const result = detectRetryTaxonomyDiamondConflicts(
      makeInput([
        { id: 'UnknownLocal', parents: [], disposition: 'unknown', source: source('e.ts', 1) },
        { id: 'Retry', parents: [], disposition: 'retryable', source: source('e.ts', 2) },
        { id: 'Child', parents: ['Retry', 'UnknownLocal'], source: source('e.ts', 3) },
      ]),
    );

    expect(result.diagnostics.map((d) => [d.code, d.classId])).toEqual([
      ['inconclusive', 'Child'],
      ['inconclusive', 'UnknownLocal'],
    ]);
  });

  it('strips extra properties from source coordinates', () => {
    const result = detectRetryTaxonomyDiamondConflicts(
      makeInput([
        {
          id: 'R',
          parents: [],
          disposition: 'retryable',
          source: { ...source('errors/r.ts', 1), snippet: 'secret-like text' } as never,
        },
        {
          id: 'T',
          parents: [],
          disposition: 'terminal',
          source: { ...source('errors/t.ts', 2), snippet: 'other text' } as never,
        },
        {
          id: 'Leaf',
          parents: ['R', 'T'],
          source: { ...source('errors/leaf.ts', 3), snippet: 'leaf text' } as never,
        },
      ]),
    );

    expect(result.diagnostics[0]?.sources).toEqual([
      source('errors/leaf.ts', 3),
      source('errors/r.ts', 1),
      source('errors/t.ts', 2),
    ]);
  });

  it('rejects duplicate IDs, mismatched revisions, and unbounded inputs', () => {
    expect(() =>
      detectRetryTaxonomyDiamondConflicts(
        makeInput([
          { id: 'Dup', parents: [] },
          { id: 'Dup', parents: [] },
        ]),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectRetryTaxonomyDiamondConflicts(
        makeInput([
          {
            id: 'BadRev',
            parents: [],
            source: { repository: 'repo', revision: 'other', path: 'errors/a.ts', line: 1 },
          },
        ]),
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      detectRetryTaxonomyDiamondConflicts(
        makeInput(Array.from({ length: 501 }, (_, i) => ({ id: `C${i}`, parents: [] }))),
      ),
    ).toThrow('invalid normalized input');
  });

  it('reports truncation as inconclusive when traversal exceeds the step budget', () => {
    // Build a deep chain of 220 classes so total per-class DFS + BFS exceeds 20,000 steps.
    const chain: RetryTaxonomyClass[] = [];
    for (let i = 0; i < 220; i++) {
      chain.push({
        id: `C${String(i).padStart(3, '0')}`,
        parents: i === 0 ? [] : [`C${String(i - 1).padStart(3, '0')}`],
        source: source('errors/chain.ts', i + 1),
      });
    }
    const result = detectRetryTaxonomyDiamondConflicts(makeInput(chain));

    expect(result.truncated).toBe(true);
    expect(result.diagnostics.some((d) => d.code === 'inconclusive')).toBe(true);
  });
});
