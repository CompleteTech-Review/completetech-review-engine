import { describe, expect, it } from 'vitest';
import {
  compareCruiserRuleSeverityDrift,
  CRUISER_RULE_SEVERITY_DRIFT_VERSION,
  type CruiserRuleSeverityDriftInput,
} from '../src/cruiser-rule-severity-drift.js';

const violation = (rule: string, source: string, target: string, severity: string) => ({
  rule,
  source,
  target,
  severity,
});

function input(
  baseViolations: ReturnType<typeof violation>[],
  headViolations: ReturnType<typeof violation>[],
  extra: Partial<CruiserRuleSeverityDriftInput> = {},
): CruiserRuleSeverityDriftInput {
  return {
    severityOrder: ['off', 'warn', 'error'],
    base: {
      reportRevision: 'depcruise-1',
      ruleConfigRef: 'config-base',
      analysisScope: 'all-source-files',
      complete: true,
      violations: baseViolations,
    },
    head: {
      reportRevision: 'depcruise-1',
      ruleConfigRef: 'config-head',
      analysisScope: 'all-source-files',
      complete: true,
      violations: headViolations,
    },
    ...extra,
  };
}

describe('dependency-cruiser retained rule severity drift', () => {
  it('compares recorded severity on retained edges independently from edge additions and resolutions', () => {
    const result = compareCruiserRuleSeverityDrift(
      input(
        [
          violation('rule-a', 'src/a.ts', 'src/x.ts', 'warn'),
          violation('rule-a', 'src/b.ts', 'src/x.ts', 'warn'),
          violation('rule-b', 'src/a.ts', 'src/x.ts', 'error'),
          violation('rule-c', 'src/c.ts', 'src/x.ts', 'error'),
        ],
        [
          violation('rule-a', 'src/b.ts', 'src/x.ts', 'error'),
          violation('rule-a', 'src/a.ts', 'src/x.ts', 'error'),
          violation('rule-b', 'src/a.ts', 'src/x.ts', 'warn'),
          violation('rule-d', 'src/d.ts', 'src/x.ts', 'warn'),
        ],
      ),
    );

    expect(result).toEqual({
      adapterVersion: CRUISER_RULE_SEVERITY_DRIFT_VERSION,
      evidenceCeiling: 'static_tool',
      comparable: true,
      incomparableReasons: [],
      reports: {
        base: { reportRevision: 'depcruise-1', ruleConfigRef: 'config-base' },
        head: { reportRevision: 'depcruise-1', ruleConfigRef: 'config-head' },
      },
      severityChanges: [
        { rule: 'rule-a', source: 'src/a.ts', target: 'src/x.ts', before: 'warn', after: 'error' },
        { rule: 'rule-a', source: 'src/b.ts', target: 'src/x.ts', before: 'warn', after: 'error' },
        { rule: 'rule-b', source: 'src/a.ts', target: 'src/x.ts', before: 'error', after: 'warn' },
      ],
      addedEdges: [{ rule: 'rule-d', source: 'src/d.ts', target: 'src/x.ts', severity: 'warn' }],
      resolvedEdges: [
        { rule: 'rule-c', source: 'src/c.ts', target: 'src/x.ts', severity: 'error' },
      ],
    });
  });

  it('keeps different rules on the same edge distinct and ignores report ordering and exact duplicates', () => {
    const rows = [
      violation('rule-a', 'src/a.ts', 'src/b.ts', 'warn'),
      violation('rule-b', 'src/a.ts', 'src/b.ts', 'error'),
    ];
    const expected = compareCruiserRuleSeverityDrift(input(rows, rows));
    const shuffled = compareCruiserRuleSeverityDrift(
      input([...rows].reverse(), [...rows].reverse()),
    );
    expect(shuffled).toEqual(expected);
    expect(expected.severityChanges).toEqual([]);
    expect(expected.addedEdges).toEqual([]);
    expect(expected.resolvedEdges).toEqual([]);
  });

  it('marks conflicting duplicate identities incomparable', () => {
    const row = violation('rule-a', 'src/a.ts', 'src/b.ts', 'warn');
    const result = compareCruiserRuleSeverityDrift(
      input([row], [row, violation('rule-a', 'src/a.ts', 'src/b.ts', 'error')]),
    );
    expect(result.comparable).toBe(false);
    expect(result.incomparableReasons).toContain('conflicting_duplicate');
    expect(result.severityChanges).toEqual([]);
    expect(result.addedEdges).toEqual([]);
    expect(result.resolvedEdges).toEqual([]);
  });

  it('withholds all deltas for incomplete, differently scoped, or unknown severity reports', () => {
    const base = violation('rule-a', 'src/a.ts', 'src/b.ts', 'warn');
    const head = violation('rule-a', 'src/a.ts', 'src/b.ts', 'critical');
    const completeInput = input([base], [base]);
    const incomplete = {
      ...completeInput,
      head: { ...completeInput.head, complete: false },
    };
    const mismatched = {
      ...completeInput,
      head: { ...completeInput.head, analysisScope: 'changed-files-only' },
    };

    for (const result of [
      compareCruiserRuleSeverityDrift(incomplete),
      compareCruiserRuleSeverityDrift(mismatched),
      compareCruiserRuleSeverityDrift(input([base], [head])),
    ]) {
      expect(result.comparable).toBe(false);
      expect(result.severityChanges).toEqual([]);
      expect(result.addedEdges).toEqual([]);
      expect(result.resolvedEdges).toEqual([]);
    }
  });
});
