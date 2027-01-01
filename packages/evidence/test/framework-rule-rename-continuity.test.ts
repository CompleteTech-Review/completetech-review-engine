import { describe, expect, it } from 'vitest';
import {
  compareFrameworkRuleRenameContinuity,
  type FrameworkRuleRenameSnapshotInput,
} from '../src/framework-rule-rename-continuity.js';

const changedFiles = [{ path: 'src/a.tsx', lines: [{ start: 1, end: 20 }] }];
const baseProvenance = { toolName: 'eslint', toolVersion: '10.0.0', tier: 0 as const };
const file = (filePath: string, messages: { severity?: number; fatal?: boolean }[]) => ({
  filePath,
  messages,
  errorCount: messages.filter((entry) => entry.severity === 2).length,
  warningCount: messages.filter((entry) => entry.severity === 1).length,
  fatalErrorCount: messages.filter((entry) => entry.fatal === true).length,
});
const message = (ruleId: string, line: number) => ({
  ruleId,
  line,
  severity: 2,
  message: 'synthetic diagnostic',
});
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const snapshot = (
  report: unknown,
  overrides: Partial<FrameworkRuleRenameSnapshotInput> = {},
): FrameworkRuleRenameSnapshotInput => ({
  report: bytes(report),
  changedFiles,
  provenance: baseProvenance,
  origin: 'executed',
  ruleIds: ['plugin/old'],
  pluginVersions: [
    { plugin: 'plugin', version: overrides.ruleIds?.includes('plugin/new') ? '2.0.0' : '1.0.0' },
  ],
  scannedPaths: ['src/a.tsx'],
  configuration: { source: 'platform', configurationRef: 'platform-eslint-v1' },
  ...overrides,
});
const rename = {
  plugin: 'plugin',
  baselineVersion: '1.0.0',
  headVersion: '2.0.0',
  baselineRuleId: 'plugin/old',
  headRuleId: 'plugin/new',
};
const input = (
  baseline: FrameworkRuleRenameSnapshotInput,
  head: FrameworkRuleRenameSnapshotInput,
) => ({
  baseline,
  head,
  correspondences: [rename],
});

describe('framework rule rename continuity', () => {
  it('matches unchanged diagnostics with an explicit version-bound rename and retains original identities', () => {
    const result = compareFrameworkRuleRenameContinuity(
      input(
        snapshot([file('src/a.tsx', [message('plugin/old', 4)])]),
        snapshot([file('src/a.tsx', [message('plugin/new', 4)])], {
          provenance: { ...baseProvenance, toolVersion: '10.1.0' },
          ruleIds: ['plugin/new'],
        }),
      ),
    );
    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.unchanged).toEqual([
      expect.objectContaining({
        path: 'src/a.tsx',
        startLine: 4,
        baselineRuleId: 'plugin/old',
        headRuleId: 'plugin/new',
        baselinePluginVersion: '1.0.0',
        headPluginVersion: '2.0.0',
        count: 1,
      }),
    ]);
    expect(result.added).toEqual([]);
    expect(result.unresolvedMappings).toEqual([]);
    expect(result.baselineConfiguration).toEqual({
      source: 'platform',
      configurationRef: 'platform-eslint-v1',
    });
    expect(result.source).toBe('static_tool');
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('reports excess occurrences after matching multiplicity through the rename', () => {
    const result = compareFrameworkRuleRenameContinuity(
      input(
        snapshot([file('src/a.tsx', [message('plugin/old', 4)])]),
        snapshot([file('src/a.tsx', [message('plugin/new', 4), message('plugin/new', 4)])], {
          provenance: { ...baseProvenance, toolVersion: '10.1.0' },
          ruleIds: ['plugin/new'],
        }),
      ),
    );
    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.added).toEqual([
      expect.objectContaining({ baselineCount: 1, headCount: 2, addedCount: 1 }),
    ]);
  });

  it('matches unchanged rule IDs without inventing a rename', () => {
    const result = compareFrameworkRuleRenameContinuity({
      baseline: snapshot([file('src/a.tsx', [message('plugin/old', 5)])]),
      head: snapshot([file('src/a.tsx', [message('plugin/old', 5)])]),
      correspondences: [],
    });
    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.unchanged).toEqual([
      expect.objectContaining({ baselineRuleId: 'plugin/old', headRuleId: 'plugin/old', count: 1 }),
    ]);
    expect(result.unresolvedMappings).toEqual([]);
  });

  it('does not apply ambiguous or version-mismatched correspondences', () => {
    const baseline = snapshot([file('src/a.tsx', [message('plugin/old', 4)])]);
    const head = snapshot([file('src/a.tsx', [message('plugin/new', 4)])], {
      provenance: { ...baseProvenance, toolVersion: '10.1.0' },
      ruleIds: ['plugin/new'],
    });
    const ambiguous = compareFrameworkRuleRenameContinuity({
      baseline,
      head,
      correspondences: [
        rename,
        { ...rename, baselineRuleId: 'plugin/old', headRuleId: 'plugin/other' },
      ],
    });
    expect(ambiguous.status).toBe('compared');
    if (ambiguous.status === 'compared') {
      expect(ambiguous.added).toHaveLength(1);
      expect(ambiguous.unresolvedMappings).toEqual([
        expect.objectContaining({ reason: 'ambiguous', baselineRuleId: 'plugin/old' }),
        expect.objectContaining({ reason: 'ambiguous', baselineRuleId: 'plugin/old' }),
      ]);
    }
    const wrongPair = compareFrameworkRuleRenameContinuity({
      baseline,
      head,
      correspondences: [{ ...rename, baselineVersion: '0.9.0' }],
    });
    expect(wrongPair.status).toBe('compared');
    if (wrongPair.status === 'compared') {
      expect(wrongPair.added).toHaveLength(1);
      expect(wrongPair.unresolvedMappings).toEqual([
        expect.objectContaining({ reason: 'version_pair_mismatch' }),
      ]);
    }
  });

  it('keeps parse errors separate and refuses comparisons with incomplete scan coverage', () => {
    const parseResult = compareFrameworkRuleRenameContinuity(
      input(
        snapshot([file('src/a.tsx', [message('plugin/old', 4)])]),
        snapshot([
          file('src/a.tsx', [
            { ruleId: null, line: 1, severity: 2, fatal: true, message: 'parse error' } as never,
          ]),
        ]),
      ),
    );
    expect(parseResult.status).toBe('parse_errors');
    const coverage = compareFrameworkRuleRenameContinuity(
      input(
        snapshot([file('src/a.tsx', [])]),
        snapshot([file('src/a.tsx', [])], { scannedPaths: [] }),
      ),
    );
    expect(coverage.status).toBe('incomplete_coverage');
    if (coverage.status === 'incomplete_coverage')
      expect(coverage.missingHeadPaths).toEqual(['src/a.tsx']);
  });

  it('validates bounded inventories, sparse inputs, and reordered rule selections', () => {
    const baseline = snapshot([file('src/a.tsx', [message('plugin/old', 4)])], {
      ruleIds: ['other/rule', 'plugin/old'],
    });
    const head = snapshot([file('src/a.tsx', [message('plugin/new', 4)])], {
      provenance: { ...baseProvenance, toolVersion: '10.1.0' },
      ruleIds: ['plugin/new', 'other/rule'],
    });
    expect(compareFrameworkRuleRenameContinuity(input(baseline, head)).status).toBe('compared');
    expect(() =>
      compareFrameworkRuleRenameContinuity({
        ...input(baseline, head),
        correspondences: new Array(1),
      }),
    ).toThrow();
    expect(() =>
      compareFrameworkRuleRenameContinuity({
        ...input(baseline, head),
        correspondences: [{ ...rename, plugin: ' ' }],
      }),
    ).toThrow();
  });
});
