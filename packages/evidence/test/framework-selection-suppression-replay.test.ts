import { describe, expect, it } from 'vitest';
import {
  compareFrameworkLintSuppressions,
  type FrameworkLintSuppressionLocation,
  type FrameworkLintSuppressionSnapshotInput,
} from '../src/framework-lint-suppression-delta.js';
import {
  selectFrameworkLintRules,
  type FrameworkRuleSetInventoryEntry,
} from '../src/framework-rule-selection.js';

const provenance = { toolName: 'eslint', toolVersion: '10.0.0', tier: 0 as const };
const changes = [{ path: 'src/view.tsx', lines: [{ start: 8, end: 8 }] }];
const platform: FrameworkRuleSetInventoryEntry = {
  source: 'platform',
  configurationRef: 'platform-v1',
  ruleIds: ['react/hooks'],
};
const repository: FrameworkRuleSetInventoryEntry = {
  source: 'repository',
  configurationRef: 'repo-v1',
  ruleIds: ['local/no-unsafe-view'],
};
const fork = {
  snapshot: { baseRepositoryId: '42', headRepositoryId: '43' },
  repositoryConfigRef: 'repo-v1',
  platformConfigRef: 'platform-v1',
};

// These are checked-in, local JSON-shaped fixtures. No ESLint process or remote corpus is used.
const fixture = {
  baseline: {
    filePath: 'src/view.tsx',
    messages: [
      { ruleId: 'react/hooks', severity: 2, message: 'synthetic platform diagnostic', line: 8 },
      {
        ruleId: 'local/no-unsafe-view',
        severity: 2,
        message: 'synthetic repository diagnostic',
        line: 8,
      },
    ],
    errorCount: 2,
    warningCount: 0,
    fatalErrorCount: 0,
  },
  head: {
    filePath: 'src/view.tsx',
    messages: [],
    errorCount: 0,
    warningCount: 0,
    fatalErrorCount: 0,
  },
  expectedForkFinding: {
    path: 'src/view.tsx',
    toolVersion: '10.0.0',
    ruleId: 'react/hooks',
    startLine: 8,
    endLine: 8,
  },
} as const;

type ExactFinding = Pick<
  FrameworkLintSuppressionLocation,
  'path' | 'toolVersion' | 'ruleId' | 'startLine' | 'endLine'
>;

function key(finding: ExactFinding): string {
  return [
    finding.path,
    finding.toolVersion,
    finding.ruleId,
    finding.startLine,
    finding.endLine,
  ].join('\0');
}

function score(expected: readonly ExactFinding[], predicted: readonly ExactFinding[]) {
  const remaining = new Map<string, number>();
  for (const finding of expected)
    remaining.set(key(finding), (remaining.get(key(finding)) ?? 0) + 1);
  let matched = 0;
  let extra = 0;
  for (const finding of predicted) {
    const findingKey = key(finding);
    const count = remaining.get(findingKey) ?? 0;
    if (count > 0) {
      matched++;
      remaining.set(findingKey, count - 1);
    } else extra++;
  }
  const missed = [...remaining.values()].reduce((total, count) => total + count, 0);
  return {
    matched,
    missed,
    extra,
    precision: predicted.length === 0 ? 0 : matched / predicted.length,
    recall: expected.length === 0 ? 0 : matched / expected.length,
  };
}

function report(file: unknown): Uint8Array {
  return Buffer.from(JSON.stringify([file]));
}

function suppression(
  ruleId: string,
  startLine: number,
  overrides: Partial<FrameworkLintSuppressionLocation> = {},
): FrameworkLintSuppressionLocation {
  return {
    path: 'src/view.tsx',
    toolVersion: provenance.toolVersion,
    ruleId,
    startLine,
    endLine: startLine,
    kind: 'directive',
    ...overrides,
  };
}

function snapshot(
  file: unknown,
  ruleIds: readonly string[],
  suppressions: readonly FrameworkLintSuppressionLocation[] = [],
  overrides: Partial<FrameworkLintSuppressionSnapshotInput> = {},
): FrameworkLintSuppressionSnapshotInput {
  return {
    report: report(file),
    changedFiles: changes,
    provenance,
    origin: 'executed',
    ruleIds,
    suppressions,
    ...overrides,
  };
}

function selectedFork(
  inventory: readonly FrameworkRuleSetInventoryEntry[] = [platform, repository],
) {
  return selectFrameworkLintRules({
    selection: fork,
    inventory,
    execution: { source: 'platform', configurationRef: 'platform-v1' },
  });
}

describe('framework selection and suppression local replay', () => {
  it('selects platform rules on a fork, compares both snapshots, and scores only eligible findings', () => {
    const baselineSelection = selectedFork();
    const headSelection = selectedFork();
    expect(baselineSelection).toMatchObject({ status: 'selected', ruleIds: ['react/hooks'] });
    expect(headSelection).toEqual(baselineSelection);
    if (baselineSelection.status !== 'selected' || headSelection.status !== 'selected') return;

    const result = compareFrameworkLintSuppressions({
      baseline: snapshot(fixture.baseline, baselineSelection.ruleIds),
      head: snapshot(fixture.head, headSelection.ruleIds, [
        suppression('react/hooks', 8),
        // Repository-only diagnostics and suppression rows are outside fork-selected scope.
        suppression('local/no-unsafe-view', 8),
        suppression('react/hooks', 20),
      ]),
    });
    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.newlySuppressed).toMatchObject([
      {
        ...fixture.expectedForkFinding,
        severity: 'high',
        change: 'changed_line',
        kind: 'directive',
      },
    ]);
    expect(result.resolvedWithoutSuppression).toEqual([]);
    expect(score([fixture.expectedForkFinding], result.newlySuppressed)).toEqual({
      matched: 1,
      missed: 0,
      extra: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('selects repository rules for matching repository identity and keeps duplicate, mismatch, and missing evidence explicit', () => {
    const sameRepository = selectFrameworkLintRules({
      selection: {
        snapshot: { baseRepositoryId: '42', headRepositoryId: '42' },
        repositoryConfigRef: 'repo-v1',
        platformConfigRef: 'platform-v1',
      },
      inventory: [platform, repository],
      execution: { source: 'repository', configurationRef: 'repo-v1' },
    });
    expect(sameRepository).toMatchObject({ status: 'selected', ruleIds: ['local/no-unsafe-view'] });

    expect(selectedFork([platform, repository, platform])).toEqual({
      status: 'unavailable',
      reason: 'configuration_ambiguous',
    });
    expect(
      selectFrameworkLintRules({
        selection: fork,
        inventory: [platform, repository],
        execution: { source: 'repository', configurationRef: 'repo-v1' },
      }),
    ).toEqual({ status: 'unavailable', reason: 'execution_mismatch' });

    const unavailable = compareFrameworkLintSuppressions({
      baseline: snapshot(fixture.baseline, ['react/hooks']),
      head: snapshot(fixture.head, ['react/hooks'], [], { suppressions: undefined }),
    });
    expect(unavailable).toEqual({
      status: 'missing_evidence',
      reason: 'head_suppressions_missing',
    });
  });

  it('requires the exact location, attributes changed lines, and never returns justification text', () => {
    const secretText = 'synthetic justification must remain private';
    const result = compareFrameworkLintSuppressions({
      baseline: snapshot(fixture.baseline, ['react/hooks']),
      head: snapshot(
        fixture.head,
        ['react/hooks'],
        [
          {
            ...suppression('react/hooks', 9),
            justification: secretText,
          } as FrameworkLintSuppressionLocation,
        ],
      ),
    });
    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.newlySuppressed).toEqual([]);
    expect(result.resolvedWithoutSuppression).toMatchObject([
      { path: 'src/view.tsx', ruleId: 'react/hooks', startLine: 8, change: 'changed_line' },
    ]);
    expect(JSON.stringify(result)).not.toContain(secretText);

    const wrongLocation = { ...fixture.expectedForkFinding, startLine: 9, endLine: 9 };
    expect(score([fixture.expectedForkFinding], [wrongLocation])).toEqual({
      matched: 0,
      missed: 1,
      extra: 1,
      precision: 0,
      recall: 0,
    });
  });
});
