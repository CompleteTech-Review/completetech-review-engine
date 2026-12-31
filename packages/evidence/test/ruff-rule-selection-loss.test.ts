import { describe, expect, it } from 'vitest';
import { compareRuffRuleSelectionLoss } from '../src/ruff-rule-selection-loss.js';
import type { RuffChangeEvidence } from '../src/ruff-change-evidence.js';

const report = (
  version = '0.11.4',
  observations: RuffChangeEvidence['observations'] = [],
): RuffChangeEvidence => ({
  format: 'sarif-2.1.0',
  source: 'static_tool',
  evidenceLevel: 'static_tool',
  tier: 0,
  tool: { name: 'ruff', version },
  observations,
  counts: { changedLine: 0, changedFile: 0, unchangedFile: 0, unmapped: 0 },
});
const inventory = (
  files: { path: string; ruleIds: string[] }[],
  extra: Record<string, unknown> = {},
) => ({
  complete: true,
  unsupportedDynamicSettings: false,
  toolVersion: '0.11.4',
  configurationRef: 'cfg-a',
  files,
  ...extra,
});
const obs = (ruleId: string, path: string) => ({
  ruleId,
  message: 'diagnostic',
  severity: 'low' as const,
  path,
  startLine: 1,
  endLine: 1,
  changeMatch: 'changed_line' as const,
  overlapsChangedLines: true,
});
const base = inventory([
  { path: 'a.py', ruleIds: ['F401', 'E501'] },
  { path: 'b.py', ruleIds: ['F401', 'E501'] },
]);
const head = inventory([
  { path: 'a.py', ruleIds: ['E501'] },
  { path: 'b.py', ruleIds: ['E501'] },
]);
const input = (overrides: Record<string, unknown> = {}) => ({
  base,
  head,
  baseReport: report(),
  headReport: report(),
  changedFiles: [{ path: 'a.py', lines: [{ start: 1, end: 1 }] }],
  correspondence: [],
  ...overrides,
});

describe('compareRuffRuleSelectionLoss', () => {
  it('reports a globally removed rule even when the changed-file report is clean', () => {
    const result = compareRuffRuleSelectionLoss(input());
    expect(result).toMatchObject({
      comparable: true,
      evidenceLevel: 'static_tool',
      globallyRemovedRules: ['F401'],
    });
    if (!result.comparable) throw new Error('expected comparable evidence');
    expect(result.pathLosses).toEqual([
      { path: 'a.py', removedRules: ['F401'] },
      { path: 'b.py', removedRules: ['F401'] },
    ]);
  });

  it('distinguishes a per-file exception and retains a diagnostic that remains enabled', () => {
    const result = compareRuffRuleSelectionLoss(
      input({
        head: inventory([
          { path: 'a.py', ruleIds: ['E501'] },
          { path: 'b.py', ruleIds: ['F401', 'E501'] },
        ]),
        headReport: report('0.11.4', [obs('E501', 'a.py')]),
      }),
    );
    expect(result).toMatchObject({
      globallyRemovedRules: [],
      pathLosses: [{ path: 'a.py', removedRules: ['F401'] }],
      retainedDiagnostics: [{ path: 'a.py', ruleId: 'E501' }],
    });
  });

  it('accepts an empty complete report as evidence input', () => {
    const result = compareRuffRuleSelectionLoss(input());
    expect(result.comparable).toBe(true);
    if (!result.comparable) throw new Error('expected comparable evidence');
    expect(result.cleanChangedFiles).toEqual(['a.py']);
  });

  it('maps a moved file only through explicit correspondence', () => {
    const result = compareRuffRuleSelectionLoss(
      input({
        base: inventory([{ path: 'old.py', ruleIds: ['F401'] }]),
        head: inventory([{ path: 'new.py', ruleIds: [] }]),
        changedFiles: [{ path: 'new.py', lines: [] }],
        correspondence: [{ basePath: 'old.py', headPath: 'new.py' }],
      }),
    );
    expect(result).toMatchObject({
      globallyRemovedRules: ['F401'],
      pathLosses: [{ path: 'new.py', removedRules: ['F401'] }],
    });
  });

  it('returns uncertain for missing inventories, dynamic settings, unmatched files, and version mismatch', () => {
    expect(
      compareRuffRuleSelectionLoss(input({ head: inventory([{ path: 'b.py', ruleIds: [] }]) })),
    ).toMatchObject({ comparable: false, reason: 'missing_inventory' });
    expect(
      compareRuffRuleSelectionLoss(
        input({ head: inventory(head.files, { unsupportedDynamicSettings: true }) }),
      ),
    ).toMatchObject({ comparable: false, reason: 'unsupported_dynamic_settings' });
    expect(
      compareRuffRuleSelectionLoss(
        input({
          head: inventory(head.files, { toolVersion: '0.12.0' }),
          headReport: report('0.12.0'),
        }),
      ),
    ).toMatchObject({ comparable: false, reason: 'tool_version_mismatch' });
    expect(
      compareRuffRuleSelectionLoss(
        input({ correspondence: [{ basePath: 'lost.py', headPath: 'a.py' }] }),
      ),
    ).toMatchObject({ comparable: false, reason: 'unmatched_file' });
  });
});
