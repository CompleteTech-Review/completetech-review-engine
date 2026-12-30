import { describe, expect, it } from 'vitest';
import {
  CRUISER_BOUNDARY_COMPARISON_VERSION,
  compareCruiserBoundaries,
  type CruiserBoundaryComparisonInput,
} from '../src/cruiser-boundary-comparison.js';
import type { DependencyCruiserReportInput } from '../src/dependency-cruiser-inventory.js';
import type { DependencyCruiserViolation } from '../src/import-boundary-delta.js';

const report = (
  edges: Record<string, readonly { kind: 'local' | 'external'; resolved?: string }[]>,
  repositoryFiles = Object.keys(edges).sort(),
  extractionComplete = true,
): DependencyCruiserReportInput => ({
  repositoryFiles,
  modules: Object.entries(edges).map(([source, dependencies]) => ({ source, dependencies })),
  extractionComplete,
});

describe('cruiser boundary comparison', () => {
  it('distinguishes a new forbidden edge alongside a persistent one with static_tool ceiling', () => {
    const persistent: DependencyCruiserViolation = {
      rule: 'no-ui-to-db',
      source: 'packages/ui/view.ts',
      target: 'packages/db/client.ts',
    };
    const introduced: DependencyCruiserViolation = {
      rule: 'core-is-pure',
      source: 'packages/core/index.ts',
      target: 'packages/db/client.ts',
    };

    const result = compareCruiserBoundaries({
      base: {
        report: report({
          'packages/core/index.ts': [],
          'packages/db/client.ts': [],
          'packages/ui/view.ts': [{ kind: 'local', resolved: 'packages/db/client.ts' }],
        }),
        violations: [persistent],
      },
      head: {
        report: report({
          'packages/core/index.ts': [
            { kind: 'local', resolved: 'packages/db/client.ts' },
            { kind: 'external', resolved: 'node_modules/pkg/index.js' },
          ],
          'packages/db/client.ts': [],
          'packages/ui/view.ts': [{ kind: 'local', resolved: 'packages/db/client.ts' }],
        }),
        violations: [introduced, persistent],
      },
    });

    expect(result).toEqual({
      adapterVersion: CRUISER_BOUNDARY_COMPARISON_VERSION,
      evidenceCeiling: 'static_tool',
      complete: true,
      incompleteReasons: { base: [], head: [] },
      violations: [
        { status: 'new', ...introduced },
        { status: 'persistent', ...persistent },
      ],
    });
  });

  it('keeps identical endpoints under different rules distinct', () => {
    const sharedEdge = {
      'packages/core/a.ts': [{ kind: 'local' as const, resolved: 'packages/db/b.ts' }],
      'packages/db/b.ts': [],
    };
    const result = compareCruiserBoundaries({
      base: {
        report: report(sharedEdge),
        violations: [
          {
            rule: 'rule-alpha',
            source: 'packages/core/a.ts',
            target: 'packages/db/b.ts',
          },
        ],
      },
      head: {
        report: report(sharedEdge),
        violations: [
          {
            rule: 'rule-beta',
            source: 'packages/core/a.ts',
            target: 'packages/db/b.ts',
          },
          {
            rule: 'rule-alpha',
            source: 'packages/core/a.ts',
            target: 'packages/db/b.ts',
          },
        ],
      },
    });

    expect(result).toEqual({
      adapterVersion: CRUISER_BOUNDARY_COMPARISON_VERSION,
      evidenceCeiling: 'static_tool',
      complete: true,
      incompleteReasons: { base: [], head: [] },
      violations: [
        {
          status: 'persistent',
          rule: 'rule-alpha',
          source: 'packages/core/a.ts',
          target: 'packages/db/b.ts',
        },
        {
          status: 'new',
          rule: 'rule-beta',
          source: 'packages/core/a.ts',
          target: 'packages/db/b.ts',
        },
      ],
    });
  });

  it('withholds the delta and preserves per-revision reasons when a local target is absent', () => {
    const result = compareCruiserBoundaries({
      base: {
        report: report({
          'src/a.ts': [{ kind: 'local', resolved: 'src/missing.ts' }],
        }),
        violations: [{ rule: 'no-missing', source: 'src/a.ts', target: 'src/missing.ts' }],
      },
      head: {
        report: report({
          'src/a.ts': [{ kind: 'local', resolved: 'src/b.ts' }],
          'src/b.ts': [],
        }),
        violations: [{ rule: 'no-a-to-b', source: 'src/a.ts', target: 'src/b.ts' }],
      },
    });

    expect(result).toEqual({
      adapterVersion: CRUISER_BOUNDARY_COMPARISON_VERSION,
      evidenceCeiling: 'static_tool',
      complete: false,
      incompleteReasons: {
        base: ['local_target_not_in_repository'],
        head: [],
      },
      violations: [],
    });
  });

  it('preserves extraction gaps for both base and head independently', () => {
    const result = compareCruiserBoundaries({
      base: {
        report: {
          repositoryFiles: ['src/a.ts', 'src/b.ts'],
          modules: [{ source: 'src/a.ts', dependencies: [{ kind: 'local' }] }],
          extractionComplete: false,
        },
        violations: [],
      },
      head: {
        report: report({
          'src/a.ts': [{ kind: 'local', resolved: 'src/outside.ts' }],
        }),
        violations: [],
      },
    });

    expect(result).toEqual({
      adapterVersion: CRUISER_BOUNDARY_COMPARISON_VERSION,
      evidenceCeiling: 'static_tool',
      complete: false,
      incompleteReasons: {
        base: ['extraction_incomplete', 'missing_report_module', 'unresolved_local_dependency'],
        head: ['local_target_not_in_repository'],
      },
      violations: [],
    });
  });

  it('rejects a violation with no corresponding direct edge in either snapshot', () => {
    const completeReport = report({
      'src/a.ts': [],
      'src/b.ts': [{ kind: 'local', resolved: 'src/a.ts' }],
    });
    const orphanViolation: DependencyCruiserViolation = {
      rule: 'no-a-to-b',
      source: 'src/a.ts',
      target: 'src/b.ts',
    };

    expect(() =>
      compareCruiserBoundaries({
        base: { report: completeReport, violations: [] },
        head: { report: completeReport, violations: [orphanViolation] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareCruiserBoundaries({
        base: { report: completeReport, violations: [orphanViolation] },
        head: { report: completeReport, violations: [] },
      }),
    ).toThrow('invalid normalized input');
  });

  it('produces identical output for shuffled inputs and duplicate entries without mutating inputs', () => {
    const input: CruiserBoundaryComparisonInput = {
      base: {
        report: {
          repositoryFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
          modules: [
            {
              source: 'src/a.ts',
              dependencies: [
                { kind: 'local', resolved: 'src/b.ts' },
                { kind: 'local', resolved: 'src/b.ts' },
              ],
            },
            { source: 'src/b.ts', dependencies: [] },
            { source: 'src/c.ts', dependencies: [{ kind: 'local', resolved: 'src/b.ts' }] },
          ],
          extractionComplete: true,
        },
        violations: [
          { rule: 'r1', source: 'src/a.ts', target: 'src/b.ts' },
          { rule: 'r1', source: 'src/a.ts', target: 'src/b.ts' },
        ],
      },
      head: {
        report: {
          repositoryFiles: ['src/a.ts', 'src/b.ts', 'src/c.ts'],
          modules: [
            {
              source: 'src/a.ts',
              dependencies: [
                { kind: 'local', resolved: 'src/b.ts' },
                { kind: 'local', resolved: 'src/c.ts' },
                { kind: 'local', resolved: 'src/b.ts' },
              ],
            },
            { source: 'src/b.ts', dependencies: [] },
            {
              source: 'src/c.ts',
              dependencies: [
                { kind: 'local', resolved: 'src/b.ts' },
                { kind: 'external', resolved: 'node_modules/ext/index.js' },
              ],
            },
          ],
          extractionComplete: true,
        },
        violations: [
          { rule: 'r2', source: 'src/c.ts', target: 'src/b.ts' },
          { rule: 'r1', source: 'src/a.ts', target: 'src/b.ts' },
          { rule: 'r1', source: 'src/c.ts', target: 'src/b.ts' },
          { rule: 'r1', source: 'src/a.ts', target: 'src/b.ts' },
        ],
      },
    };
    const before = structuredClone(input);
    const expected = compareCruiserBoundaries(input);

    const shuffled: CruiserBoundaryComparisonInput = {
      base: {
        report: {
          ...input.base.report,
          repositoryFiles: [...input.base.report.repositoryFiles].reverse(),
          modules: [...input.base.report.modules]
            .reverse()
            .map((m) => ({ ...m, dependencies: [...m.dependencies].reverse() })),
        },
        violations: [...input.base.violations].reverse(),
      },
      head: {
        report: {
          ...input.head.report,
          repositoryFiles: [...input.head.report.repositoryFiles].reverse(),
          modules: [...input.head.report.modules]
            .reverse()
            .map((m) => ({ ...m, dependencies: [...m.dependencies].reverse() })),
        },
        violations: [...input.head.violations].reverse(),
      },
    };

    expect(expected.violations).toEqual([
      { status: 'persistent', rule: 'r1', source: 'src/a.ts', target: 'src/b.ts' },
      { status: 'new', rule: 'r1', source: 'src/c.ts', target: 'src/b.ts' },
      { status: 'new', rule: 'r2', source: 'src/c.ts', target: 'src/b.ts' },
    ]);
    expect(compareCruiserBoundaries(shuffled)).toEqual(expected);
    expect(input).toEqual(before);
  });

  it('derives modules from each report once', () => {
    let baseReads = 0;
    let headReads = 0;
    const baseReport = report({ 'src/a.ts': [] });
    const headReport = report({ 'src/a.ts': [] });

    const input: CruiserBoundaryComparisonInput = {
      base: {
        get report() {
          baseReads += 1;
          return baseReport;
        },
        violations: [],
      },
      head: {
        get report() {
          headReads += 1;
          return headReport;
        },
        violations: [],
      },
    };

    expect(compareCruiserBoundaries(input)).toEqual({
      adapterVersion: CRUISER_BOUNDARY_COMPARISON_VERSION,
      evidenceCeiling: 'static_tool',
      complete: true,
      incompleteReasons: { base: [], head: [] },
      violations: [],
    });
    expect(baseReads).toBe(1);
    expect(headReads).toBe(1);
  });

  it('ignores extra report fields and rejects malformed or oversized inputs without echoing data', () => {
    const valid = report({
      'src/a.ts': [{ kind: 'local', resolved: 'src/b.ts' }],
      'src/b.ts': [],
    });

    const withExtras = compareCruiserBoundaries({
      base: {
        report: valid,
        violations: [],
      },
      head: {
        report: valid,
        configPath: '.dependency-cruiser.cjs',
        violations: [
          {
            rule: 'custom-rule',
            source: 'src/a.ts',
            target: 'src/b.ts',
            comment: 'private note',
          },
        ],
      },
    } as never);

    expect(JSON.stringify(withExtras)).not.toContain('.dependency-cruiser.cjs');
    expect(JSON.stringify(withExtras)).not.toContain('private note');

    const incompleteReport = report({ 'src/a.ts': [] }, ['src/a.ts'], false);
    const badInputs: unknown[] = [
      null,
      { base: null, head: { report: valid, violations: [] } },
      { base: { report: valid, violations: [] }, head: null },
      {
        base: { report: incompleteReport, violations: 'bad' },
        head: { report: valid, violations: [] },
      },
      {
        base: { report: incompleteReport, violations: new Array(1) },
        head: { report: valid, violations: [] },
      },
      {
        base: {
          report: incompleteReport,
          violations: Array.from({ length: 10001 }, () => ({
            rule: 'r',
            source: 'src/a.ts',
            target: 'src/a.ts',
          })),
        },
        head: { report: valid, violations: [] },
      },
      {
        base: {
          report: incompleteReport,
          violations: [{ rule: 'bad rule', source: 'src/a.ts', target: 'src/a.ts' }],
        },
        head: { report: valid, violations: [] },
      },
    ];

    for (const bad of badInputs) {
      expect(() => compareCruiserBoundaries(bad as never)).toThrow(
        'invalid cruiser boundary comparison',
      );
    }

    expect(() =>
      compareCruiserBoundaries({
        base: {
          report: report({ '../secret.ts': [] }),
          violations: [],
        },
        head: { report: valid, violations: [] },
      }),
    ).toThrow('invalid dependency-cruiser inventory');
  });
});
