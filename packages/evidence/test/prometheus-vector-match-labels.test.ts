import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_VECTOR_MATCH_LABELS_VERSION,
  checkPrometheusVectorMatchLabels,
  type PrometheusExpressionInventory,
  type PrometheusExpressionRuleObservation,
  type PrometheusVectorMatchObservation,
  type PrometheusVectorOperandObservation,
} from '../src/prometheus-vector-match-labels.js';

const operand = (
  labels: readonly string[],
  overrides: Partial<PrometheusVectorOperandObservation> = {},
): PrometheusVectorOperandObservation => ({
  comparable: true,
  labelSet: { status: 'complete', labels },
  source: { file: 'rules/api.yml', line: 15 },
  ...overrides,
});

const vectorMatch = (
  overrides: Partial<PrometheusVectorMatchObservation> = {},
): PrometheusVectorMatchObservation => ({
  id: 'ratio-1',
  modifier: { kind: 'on', labels: ['env', 'service'] },
  left: operand(['env', 'service', 'instance'], { source: { file: 'rules/api.yml', line: 15 } }),
  right: operand(['env', 'service', 'instance'], { source: { file: 'rules/api.yml', line: 16 } }),
  source: { file: 'rules/api.yml', line: 14 },
  ...overrides,
});

const rule = (
  overrides: Partial<PrometheusExpressionRuleObservation> = {},
): PrometheusExpressionRuleObservation => ({
  ruleset: 'production',
  group: 'api',
  kind: 'alert',
  name: 'HighErrorRatio',
  source: { file: 'rules/api.yml', line: 10 },
  matches: [vectorMatch()],
  ...overrides,
});

const complete = (
  rules: readonly PrometheusExpressionRuleObservation[],
): PrometheusExpressionInventory => ({
  status: 'complete',
  rules,
});

const check = (
  base: readonly PrometheusExpressionRuleObservation[],
  head: readonly PrometheusExpressionRuleObservation[],
) => checkPrometheusVectorMatchLabels({ base: complete(base), head: complete(head) });

describe('offline Prometheus vector matching label check', () => {
  it('reports no diagnostics when retained matching labels are present on both operands', () => {
    const result = check(
      [rule()],
      [
        rule({
          source: { file: 'rules/api-moved.yml', line: 22 },
          matches: [
            vectorMatch({
              modifier: { kind: 'on', labels: ['service', 'env'] },
              left: operand(['instance', 'service', 'env']),
              right: operand(['service', 'env', 'instance']),
            }),
          ],
        }),
      ],
    );

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_VECTOR_MATCH_LABELS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      diagnostics: [],
      unassessed: [],
    });
  });

  it('identifies rule, side, label and source when a retained rule now matches on a missing label', () => {
    const result = check(
      [rule()],
      [
        rule({
          source: { file: 'rules/api-head.yml', line: 30 },
          matches: [
            vectorMatch({
              modifier: { kind: 'on', labels: ['env', 'service', 'region'] },
              left: operand(['env', 'service'], { source: { file: 'rules/left.yml', line: 41 } }),
              right: operand(['env', 'service', 'region'], {
                source: { file: 'rules/right.yml', line: 42 },
              }),
            }),
          ],
        }),
      ],
    );

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_VECTOR_MATCH_LABELS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      diagnostics: [
        {
          ruleset: 'production',
          group: 'api',
          kind: 'alert',
          name: 'HighErrorRatio',
          matchId: 'ratio-1',
          side: 'left',
          label: 'region',
          source: { file: 'rules/left.yml', line: 41 },
          ruleSource: { file: 'rules/api-head.yml', line: 30 },
          evidenceLevel: 'static_tool',
        },
      ],
      unassessed: [],
    });
  });

  it('reports when an operand drops a label that the retained rule still explicitly matches on', () => {
    const result = check(
      [rule()],
      [
        rule({
          matches: [
            vectorMatch({
              left: operand(['env', 'service'], { source: { file: 'rules/api.yml', line: 15 } }),
              right: operand(['env'], { source: { file: 'rules/api.yml', line: 19 } }),
            }),
          ],
        }),
      ],
    );

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_VECTOR_MATCH_LABELS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      diagnostics: [
        {
          ruleset: 'production',
          group: 'api',
          kind: 'alert',
          name: 'HighErrorRatio',
          matchId: 'ratio-1',
          side: 'right',
          label: 'service',
          source: { file: 'rules/api.yml', line: 19 },
          ruleSource: { file: 'rules/api.yml', line: 10 },
          evidenceLevel: 'static_tool',
        },
      ],
      unassessed: [],
    });
  });

  it('separates ordinary output label loss from vector matching label mismatches', () => {
    const result = check(
      [
        rule({
          matches: [
            vectorMatch({
              modifier: { kind: 'on', labels: ['env'] },
              left: operand(['env', 'instance', 'pod']),
              right: operand(['env', 'instance', 'zone']),
            }),
          ],
        }),
      ],
      [
        rule({
          matches: [
            vectorMatch({
              modifier: { kind: 'on', labels: ['env'] },
              left: operand(['env']),
              right: operand(['env']),
            }),
          ],
        }),
      ],
    );

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_VECTOR_MATCH_LABELS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      diagnostics: [],
      unassessed: [],
    });
  });

  it('does not re-report a missing matching label that was already absent in base', () => {
    const missingInBoth = rule({
      matches: [
        vectorMatch({
          modifier: { kind: 'on', labels: ['env', 'region'] },
          left: operand(['env']),
          right: operand(['env', 'region']),
        }),
      ],
    });

    expect(check([missingInBoth], [missingInBoth])).toEqual({
      validatorVersion: PROMETHEUS_VECTOR_MATCH_LABELS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'compared',
      diagnostics: [],
      unassessed: [],
    });
  });

  it('reports a newly added vector match on a retained rule when a matching label is absent', () => {
    const result = check(
      [rule({ matches: [] })],
      [
        rule({
          matches: [
            vectorMatch({
              id: 'ratio-new',
              modifier: { kind: 'on', labels: ['env', 'zone'] },
              left: operand(['env', 'zone']),
              right: operand(['env'], { source: { file: 'rules/right-new.yml', line: 55 } }),
            }),
          ],
        }),
      ],
    );

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        ruleset: 'production',
        group: 'api',
        kind: 'alert',
        name: 'HighErrorRatio',
        matchId: 'ratio-new',
        side: 'right',
        label: 'zone',
        source: { file: 'rules/right-new.yml', line: 55 },
        ruleSource: { file: 'rules/api.yml', line: 10 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('ignores added and removed rules and keeps alert and recording rules distinct', () => {
    const result = check(
      [
        rule({ kind: 'alert', name: 'RemovedAlert' }),
        rule({ kind: 'recording', name: 'SharedName' }),
        rule({ kind: 'alert', name: 'SharedName' }),
      ],
      [
        rule({ kind: 'alert', name: 'AddedAlert' }),
        rule({ kind: 'recording', name: 'SharedName' }),
        rule({
          kind: 'alert',
          name: 'SharedName',
          matches: [
            vectorMatch({
              modifier: { kind: 'on', labels: ['env', 'service'] },
              left: operand(['env']),
              right: operand(['env', 'service']),
            }),
          ],
        }),
      ],
    );

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        ruleset: 'production',
        group: 'api',
        kind: 'alert',
        name: 'SharedName',
        matchId: 'ratio-1',
        side: 'left',
        label: 'service',
        source: { file: 'rules/api.yml', line: 15 },
        ruleSource: { file: 'rules/api.yml', line: 10 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('marks dynamic labels, incomplete label sets, non-comparable operands and unsupported modifiers as unassessed', () => {
    const result = check(
      [
        rule({
          name: 'UnassessedCases',
          matches: [
            vectorMatch({ id: 'm-dynamic-operand' }),
            vectorMatch({ id: 'm-dynamic-modifier' }),
            vectorMatch({ id: 'm-incomplete-operand' }),
            vectorMatch({ id: 'm-non-comparable' }),
            vectorMatch({ id: 'm-implicit' }),
            vectorMatch({ id: 'm-ignoring' }),
            vectorMatch({ id: 'm-unsupported' }),
          ],
        }),
      ],
      [
        rule({
          name: 'UnassessedCases',
          matches: [
            vectorMatch({
              id: 'm-dynamic-operand',
              left: operand([], {
                labelSet: { status: 'dynamic' },
                source: { file: 'rules/dyn.yml', line: 11 },
              }),
            }),
            vectorMatch({
              id: 'm-dynamic-modifier',
              modifier: { kind: 'on', labels: ['env'], dynamicLabels: true },
              source: { file: 'rules/dyn.yml', line: 22 },
            }),
            vectorMatch({
              id: 'm-incomplete-operand',
              right: operand([], {
                labelSet: { status: 'incomplete' },
                source: { file: 'rules/inc.yml', line: 33 },
              }),
            }),
            vectorMatch({
              id: 'm-non-comparable',
              right: operand(['env'], {
                comparable: false,
                source: { file: 'rules/cmp.yml', line: 44 },
              }),
            }),
            vectorMatch({
              id: 'm-implicit',
              modifier: { kind: 'implicit' },
              source: { file: 'rules/imp.yml', line: 55 },
            }),
            vectorMatch({
              id: 'm-ignoring',
              modifier: { kind: 'ignoring' },
              source: { file: 'rules/ign.yml', line: 66 },
            }),
            vectorMatch({
              id: 'm-unsupported',
              modifier: { kind: 'unsupported' },
              source: { file: 'rules/uns.yml', line: 77 },
            }),
          ],
        }),
      ],
    );

    expect(result.status).toBe('partial');
    expect(result.diagnostics).toEqual([]);
    expect(result.unassessed).toEqual([
      {
        ruleset: 'production',
        group: 'api',
        kind: 'alert',
        name: 'UnassessedCases',
        matchId: 'm-dynamic-modifier',
        reason: 'dynamic_labels',
        snapshot: 'head',
        source: { file: 'rules/dyn.yml', line: 22 },
        ruleSource: { file: 'rules/api.yml', line: 10 },
      },
      {
        ruleset: 'production',
        group: 'api',
        kind: 'alert',
        name: 'UnassessedCases',
        matchId: 'm-dynamic-operand',
        reason: 'dynamic_labels',
        snapshot: 'head',
        side: 'left',
        source: { file: 'rules/dyn.yml', line: 11 },
        ruleSource: { file: 'rules/api.yml', line: 10 },
      },
      {
        ruleset: 'production',
        group: 'api',
        kind: 'alert',
        name: 'UnassessedCases',
        matchId: 'm-ignoring',
        reason: 'unsupported_modifier',
        snapshot: 'head',
        source: { file: 'rules/ign.yml', line: 66 },
        ruleSource: { file: 'rules/api.yml', line: 10 },
      },
      {
        ruleset: 'production',
        group: 'api',
        kind: 'alert',
        name: 'UnassessedCases',
        matchId: 'm-implicit',
        reason: 'implicit_matching',
        snapshot: 'head',
        source: { file: 'rules/imp.yml', line: 55 },
        ruleSource: { file: 'rules/api.yml', line: 10 },
      },
      {
        ruleset: 'production',
        group: 'api',
        kind: 'alert',
        name: 'UnassessedCases',
        matchId: 'm-incomplete-operand',
        reason: 'incomplete_label_set',
        snapshot: 'head',
        side: 'right',
        source: { file: 'rules/inc.yml', line: 33 },
        ruleSource: { file: 'rules/api.yml', line: 10 },
      },
      {
        ruleset: 'production',
        group: 'api',
        kind: 'alert',
        name: 'UnassessedCases',
        matchId: 'm-non-comparable',
        reason: 'non_comparable_operands',
        snapshot: 'head',
        side: 'right',
        source: { file: 'rules/cmp.yml', line: 44 },
        ruleSource: { file: 'rules/api.yml', line: 10 },
      },
      {
        ruleset: 'production',
        group: 'api',
        kind: 'alert',
        name: 'UnassessedCases',
        matchId: 'm-unsupported',
        reason: 'unsupported_modifier',
        snapshot: 'head',
        source: { file: 'rules/uns.yml', line: 77 },
        ruleSource: { file: 'rules/api.yml', line: 10 },
      },
    ]);
  });

  it('preserves valid diagnostics alongside unassessed entries for mixed evidence', () => {
    const validBase = rule({ name: 'ValidRule' });
    const validHead = rule({
      name: 'ValidRule',
      matches: [
        vectorMatch({
          left: operand(['env'], { source: { file: 'rules/valid.yml', line: 18 } }),
          right: operand(['env', 'service']),
        }),
      ],
    });
    const incompleteBase = rule({
      name: 'IncompleteBaseRule',
      matches: [
        vectorMatch({
          left: operand([], {
            labelSet: { status: 'incomplete' },
            source: { file: 'rules/base-inc.yml', line: 9 },
          }),
        }),
      ],
    });
    const incompleteHead = rule({
      name: 'IncompleteBaseRule',
      matches: [
        vectorMatch({
          left: operand(['env']),
          right: operand(['env', 'service']),
        }),
      ],
    });

    const result = check([validBase, incompleteBase], [validHead, incompleteHead]);

    expect(result.status).toBe('partial');
    expect(result.diagnostics).toEqual([
      {
        ruleset: 'production',
        group: 'api',
        kind: 'alert',
        name: 'ValidRule',
        matchId: 'ratio-1',
        side: 'left',
        label: 'service',
        source: { file: 'rules/valid.yml', line: 18 },
        ruleSource: { file: 'rules/api.yml', line: 10 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.unassessed).toEqual([
      {
        ruleset: 'production',
        group: 'api',
        kind: 'alert',
        name: 'IncompleteBaseRule',
        matchId: 'ratio-1',
        reason: 'incomplete_label_set',
        snapshot: 'base',
        side: 'left',
        source: { file: 'rules/base-inc.yml', line: 9 },
        ruleSource: { file: 'rules/api.yml', line: 10 },
      },
    ]);
  });

  it('returns incomplete when either inventory is omitted or parse_failed', () => {
    const empty = complete([]);
    expect(checkPrometheusVectorMatchLabels({ base: { status: 'omitted' }, head: empty })).toEqual({
      validatorVersion: PROMETHEUS_VECTOR_MATCH_LABELS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['base'],
      diagnostics: [],
      unassessed: [],
    });
    expect(
      checkPrometheusVectorMatchLabels({
        base: { status: 'parse_failed' },
        head: { status: 'omitted' },
      }),
    ).toEqual({
      validatorVersion: PROMETHEUS_VECTOR_MATCH_LABELS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable: ['base', 'head'],
      diagnostics: [],
      unassessed: [],
    });
  });

  it('rejects duplicate identities, duplicate match ids, duplicate labels and malformed inputs', () => {
    const a = rule();
    const aDup = rule({ source: { file: 'rules/other.yml', line: 99 } });

    expect(() => check([a, aDup], [a])).toThrow('invalid normalized input');
    expect(() => check([a], [a, aDup])).toThrow('invalid normalized input');
    expect(() => check([rule({ matches: [vectorMatch(), vectorMatch()] })], [])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      check(
        [rule({ matches: [vectorMatch({ modifier: { kind: 'on', labels: ['env', 'env'] } })] })],
        [],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      check([rule({ matches: [vectorMatch({ left: operand(['env', 'env']) })] })], []),
    ).toThrow('invalid normalized input');
    expect(() => check([rule({ ruleset: '' })], [])).toThrow('invalid normalized input');
    expect(() => check([rule({ group: '../bad' })], [])).toThrow('invalid normalized input');
    expect(() => check([rule({ source: { file: '/abs/path.yml', line: 1 } })], [])).toThrow(
      'invalid normalized input',
    );
    expect(() => check([rule({ source: { file: 'rules/a.yml', line: 0 } })], [])).toThrow(
      'invalid normalized input',
    );
    expect(() => check([rule({ matches: [vectorMatch({ id: '../bad-id' })] })], [])).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      check(
        [rule({ matches: [vectorMatch({ modifier: { kind: 'on', labels: ['bad-label'] } })] })],
        [],
      ),
    ).toThrow('invalid normalized input');
  });

  it('produces deterministic ordering regardless of input rule, match or label order', () => {
    const r1Base = rule({ group: 'api', name: 'R1' });
    const r2Base = rule({ group: 'worker', name: 'R2' });
    const r1Head = rule({
      group: 'api',
      name: 'R1',
      matches: [
        vectorMatch({
          modifier: { kind: 'on', labels: ['service', 'env'] },
          left: operand([]),
          right: operand([]),
        }),
      ],
    });
    const r2Head = rule({
      group: 'worker',
      name: 'R2',
      matches: [
        vectorMatch({
          modifier: { kind: 'on', labels: ['env'] },
          left: operand([]),
          right: operand(['env']),
        }),
      ],
    });

    expect(check([r1Base, r2Base], [r1Head, r2Head])).toEqual(
      check([r2Base, r1Base], [r2Head, r1Head]),
    );
  });
});
