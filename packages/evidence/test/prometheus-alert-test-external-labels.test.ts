import { describe, expect, it } from 'vitest';
import {
  comparePrometheusAlertTestExternalLabels,
  PROMETHEUS_ALERT_TEST_EXTERNAL_LABELS_VERSION,
  type PrometheusAlertAnnotationExternalLabelSpec,
  type PrometheusAlertRuleExternalLabelInventory,
  type PrometheusAlertRuleExternalLabels,
  type PrometheusAlertTestExpectation,
  type PrometheusAlertTestExternalLabelsInput,
  type PrometheusAlertTestExternalLabelsSnapshot,
  type PromtoolTestGroupExternalLabels,
  type PromtoolTestGroupInventory,
} from '../src/prometheus-alert-test-external-labels.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';

const annotation = (
  key: string,
  externalLabelKeys: readonly string[],
  overrides: Partial<PrometheusAlertAnnotationExternalLabelSpec> = {},
): PrometheusAlertAnnotationExternalLabelSpec => ({
  key,
  complete: true,
  externalLabelKeys,
  ...overrides,
});

const rule = (
  overrides: Partial<PrometheusAlertRuleExternalLabels> = {},
): PrometheusAlertRuleExternalLabels => ({
  file: 'rules/api.yml',
  group: 'api',
  alert: 'HighLatency',
  complete: true,
  annotations: [annotation('description', ['cluster'])],
  ...overrides,
});

const expectation = (
  overrides: Partial<PrometheusAlertTestExpectation> = {},
): PrometheusAlertTestExpectation => ({
  id: 'case-1',
  alert: 'HighLatency',
  ruleFile: 'rules/api.yml',
  ruleGroup: 'api',
  ...overrides,
});

const testGroup = (
  overrides: Partial<PromtoolTestGroupExternalLabels> = {},
): PromtoolTestGroupExternalLabels => ({
  file: 'tests/api_test.yml',
  group: 'prod-us-east',
  complete: true,
  ruleFiles: ['rules/api.yml'],
  externalLabelKeys: ['cluster'],
  expectations: [expectation()],
  ...overrides,
});

const snapshot = (
  rules: readonly PrometheusAlertRuleExternalLabels[] = [rule()],
  testGroups: readonly PromtoolTestGroupExternalLabels[] = [testGroup()],
  flags: { rulesComplete?: boolean; testGroupsComplete?: boolean } = {},
): PrometheusAlertTestExternalLabelsSnapshot => ({
  rules: {
    complete: flags.rulesComplete ?? true,
    rules,
  },
  testGroups: {
    complete: flags.testGroupsComplete ?? true,
    testGroups,
  },
});

const validProvenance: TrustedToolProvenance = {
  toolName: 'promtool',
  toolVersion: '3.2.1',
  tier: 0,
};

describe('Prometheus alert test external label comparison', () => {
  it('flags a retained expectation that loses a required external label with rule, annotation and test case identity', () => {
    const before = snapshot([rule()], [testGroup({ externalLabelKeys: ['cluster', 'env'] })]);
    const after = snapshot([rule()], [testGroup({ externalLabelKeys: ['env'] })]);

    const result = comparePrometheusAlertTestExternalLabels({ before, after });

    expect(result).toEqual({
      validatorVersion: PROMETHEUS_ALERT_TEST_EXTERNAL_LABELS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'complete',
      diagnostics: [
        {
          code: 'missing-external-label',
          rule: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
          annotation: 'description',
          externalLabel: 'cluster',
          testCase: { file: 'tests/api_test.yml', group: 'prod-us-east', id: 'case-1' },
        },
      ],
    });
  });

  it('ignores pre-existing gaps, satisfied external labels, and added or removed expectations', () => {
    const before = snapshot(
      [rule({ annotations: [annotation('description', ['cluster', 'region'])] })],
      [
        testGroup({
          externalLabelKeys: ['cluster'],
          expectations: [
            expectation({ id: 'retained-preexisting' }),
            expectation({ id: 'removed' }),
          ],
        }),
      ],
    );
    const after = snapshot(
      [rule({ annotations: [annotation('description', ['cluster', 'region'])] })],
      [
        testGroup({
          externalLabelKeys: ['cluster'],
          expectations: [expectation({ id: 'retained-preexisting' }), expectation({ id: 'added' })],
        }),
      ],
    );

    const result = comparePrometheusAlertTestExternalLabels({ before, after });
    expect(result).toEqual({
      validatorVersion: PROMETHEUS_ALERT_TEST_EXTERNAL_LABELS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'complete',
      diagnostics: [],
    });
  });

  it('keeps external labels separate from series labels when the same key is only in series labels', () => {
    // Moving `cluster` from test group externalLabelKeys to seriesLabelKeys still creates a new gap.
    const movedToSeries = comparePrometheusAlertTestExternalLabels({
      before: snapshot(
        [rule({ annotations: [annotation('description', ['cluster'])] })],
        [
          testGroup({
            externalLabelKeys: ['cluster'],
            seriesLabelKeys: [],
            expectations: [expectation({ seriesLabelKeys: [] })],
          }),
        ],
      ),
      after: snapshot(
        [rule({ annotations: [annotation('description', ['cluster'])] })],
        [
          testGroup({
            externalLabelKeys: [],
            seriesLabelKeys: ['cluster'],
            expectations: [expectation({ seriesLabelKeys: ['cluster'] })],
          }),
        ],
      ),
    });

    expect(movedToSeries.status).toBe('complete');
    expect(movedToSeries.diagnostics).toEqual([
      {
        code: 'missing-external-label',
        rule: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
        annotation: 'description',
        externalLabel: 'cluster',
        testCase: { file: 'tests/api_test.yml', group: 'prod-us-east', id: 'case-1' },
      },
    ]);

    // When the rule annotation only references `cluster` as a series label, dropping it from externalLabelKeys is not a gap.
    const seriesOnlyReference = comparePrometheusAlertTestExternalLabels({
      before: snapshot(
        [
          rule({
            annotations: [annotation('description', [], { seriesLabelKeys: ['cluster'] })],
          }),
        ],
        [testGroup({ externalLabelKeys: ['cluster'], seriesLabelKeys: ['cluster'] })],
      ),
      after: snapshot(
        [
          rule({
            annotations: [annotation('description', [], { seriesLabelKeys: ['cluster'] })],
          }),
        ],
        [testGroup({ externalLabelKeys: [], seriesLabelKeys: ['cluster'] })],
      ),
    });

    expect(seriesOnlyReference.status).toBe('complete');
    expect(seriesOnlyReference.diagnostics).toEqual([]);
  });

  it('evaluates different test groups for one alert independently', () => {
    const before = snapshot(
      [rule()],
      [
        testGroup({
          group: 'group-loses-label',
          externalLabelKeys: ['cluster'],
          expectations: [expectation({ id: 'case-1' })],
        }),
        testGroup({
          group: 'group-keeps-label',
          externalLabelKeys: ['cluster'],
          expectations: [expectation({ id: 'case-1' })],
        }),
        testGroup({
          group: 'group-preexisting-gap',
          externalLabelKeys: [],
          expectations: [expectation({ id: 'case-1' })],
        }),
      ],
    );
    const after = snapshot(
      [rule()],
      [
        testGroup({
          group: 'group-loses-label',
          externalLabelKeys: [],
          expectations: [expectation({ id: 'case-1' })],
        }),
        testGroup({
          group: 'group-keeps-label',
          externalLabelKeys: ['cluster'],
          expectations: [expectation({ id: 'case-1' })],
        }),
        testGroup({
          group: 'group-preexisting-gap',
          externalLabelKeys: [],
          expectations: [expectation({ id: 'case-1' })],
        }),
      ],
    );

    const result = comparePrometheusAlertTestExternalLabels({ before, after });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-external-label',
        rule: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
        annotation: 'description',
        externalLabel: 'cluster',
        testCase: { file: 'tests/api_test.yml', group: 'group-loses-label', id: 'case-1' },
      },
    ]);
  });

  it('flags new gaps introduced by an updated annotation template and clears removed references', () => {
    const addedRequirement = comparePrometheusAlertTestExternalLabels({
      before: snapshot(
        [rule({ annotations: [annotation('description', ['cluster'])] })],
        [testGroup({ externalLabelKeys: ['cluster'] })],
      ),
      after: snapshot(
        [
          rule({
            annotations: [
              annotation('description', ['cluster', 'region']),
              annotation('runbook_url', ['environment']),
            ],
          }),
        ],
        [testGroup({ externalLabelKeys: ['cluster'] })],
      ),
    });

    expect(addedRequirement.status).toBe('complete');
    expect(addedRequirement.diagnostics).toEqual([
      {
        code: 'missing-external-label',
        rule: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
        annotation: 'description',
        externalLabel: 'region',
        testCase: { file: 'tests/api_test.yml', group: 'prod-us-east', id: 'case-1' },
      },
      {
        code: 'missing-external-label',
        rule: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
        annotation: 'runbook_url',
        externalLabel: 'environment',
        testCase: { file: 'tests/api_test.yml', group: 'prod-us-east', id: 'case-1' },
      },
    ]);

    const droppedRequirement = comparePrometheusAlertTestExternalLabels({
      before: snapshot(
        [rule({ annotations: [annotation('description', ['cluster', 'region'])] })],
        [testGroup({ externalLabelKeys: ['cluster', 'region'] })],
      ),
      after: snapshot(
        [rule({ annotations: [annotation('description', ['cluster'])] })],
        [testGroup({ externalLabelKeys: ['cluster'] })],
      ),
    });

    expect(droppedRequirement.status).toBe('complete');
    expect(droppedRequirement.diagnostics).toEqual([]);
  });

  it('reports duplicate rules and ambiguous rule references as inconclusive without emitting false gaps', () => {
    // Identical (file, group, alert) duplicate rule in after inventory
    const duplicateRule = comparePrometheusAlertTestExternalLabels({
      before: snapshot([rule()], [testGroup({ externalLabelKeys: ['cluster'] })]),
      after: snapshot(
        [
          rule({ annotations: [annotation('description', ['cluster'])] }),
          rule({ annotations: [annotation('description', ['cluster', 'region'])] }),
        ],
        [testGroup({ externalLabelKeys: [] })],
      ),
    });

    expect(duplicateRule.status).toBe('inconclusive');
    expect(duplicateRule.diagnostics).toEqual([
      {
        code: 'duplicate-rule',
        side: 'after',
        rule: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
      },
    ]);

    // Underspecified expectation matching two distinct rules with the same alert name
    const ruleA = rule({ file: 'rules/api.yml', group: 'api', alert: 'HighLatency' });
    const ruleB = rule({ file: 'rules/worker.yml', group: 'worker', alert: 'HighLatency' });
    const ambiguous = comparePrometheusAlertTestExternalLabels({
      before: snapshot(
        [ruleA, ruleB],
        [
          testGroup({
            ruleFiles: ['rules/api.yml', 'rules/worker.yml'],
            externalLabelKeys: ['cluster'],
            expectations: [{ id: 'case-1', alert: 'HighLatency' }],
          }),
        ],
      ),
      after: snapshot(
        [ruleA, ruleB],
        [
          testGroup({
            ruleFiles: ['rules/api.yml', 'rules/worker.yml'],
            externalLabelKeys: [],
            expectations: [{ id: 'case-1', alert: 'HighLatency' }],
          }),
        ],
      ),
    });

    expect(ambiguous.status).toBe('inconclusive');
    expect(ambiguous.diagnostics).toEqual([
      {
        code: 'ambiguous-rule-reference',
        side: 'before',
        alert: 'HighLatency',
        testCase: { file: 'tests/api_test.yml', group: 'prod-us-east', id: 'case-1' },
      },
      {
        code: 'ambiguous-rule-reference',
        side: 'after',
        alert: 'HighLatency',
        testCase: { file: 'tests/api_test.yml', group: 'prod-us-east', id: 'case-1' },
      },
    ]);

    // Narrowing with testGroup.ruleFiles resolves the same-named alert cleanly
    const narrowed = comparePrometheusAlertTestExternalLabels({
      before: snapshot(
        [ruleA, ruleB],
        [
          testGroup({
            ruleFiles: ['rules/api.yml'],
            externalLabelKeys: ['cluster'],
            expectations: [{ id: 'case-1', alert: 'HighLatency' }],
          }),
        ],
      ),
      after: snapshot(
        [ruleA, ruleB],
        [
          testGroup({
            ruleFiles: ['rules/api.yml'],
            externalLabelKeys: [],
            expectations: [{ id: 'case-1', alert: 'HighLatency' }],
          }),
        ],
      ),
    });

    expect(narrowed.status).toBe('complete');
    expect(narrowed.diagnostics).toEqual([
      {
        code: 'missing-external-label',
        rule: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
        annotation: 'description',
        externalLabel: 'cluster',
        testCase: { file: 'tests/api_test.yml', group: 'prod-us-east', id: 'case-1' },
      },
    ]);
  });

  it('handles missing rule references as inconclusive and annotations with no external references as clean', () => {
    const missingRule = comparePrometheusAlertTestExternalLabels({
      before: snapshot([rule()], [testGroup({ externalLabelKeys: ['cluster'] })]),
      after: snapshot([], [testGroup({ externalLabelKeys: [] })]),
    });

    expect(missingRule.status).toBe('inconclusive');
    expect(missingRule.diagnostics).toEqual([
      {
        code: 'missing-rule-reference',
        side: 'after',
        alert: 'HighLatency',
        ruleFile: 'rules/api.yml',
        ruleGroup: 'api',
        testCase: { file: 'tests/api_test.yml', group: 'prod-us-east', id: 'case-1' },
      },
    ]);

    const noExternalRefs = comparePrometheusAlertTestExternalLabels({
      before: snapshot(
        [rule({ annotations: [annotation('summary', [])] })],
        [testGroup({ externalLabelKeys: ['cluster'] })],
      ),
      after: snapshot(
        [rule({ annotations: [annotation('summary', [])] })],
        [testGroup({ externalLabelKeys: [] })],
      ),
    });

    expect(noExternalRefs.status).toBe('complete');
    expect(noExternalRefs.diagnostics).toEqual([]);
  });

  it('marks incomplete parsing inconclusive across inventory, test group, rule, and annotation levels', () => {
    const incompleteRuleInventory = comparePrometheusAlertTestExternalLabels({
      before: snapshot([rule()], [testGroup()], { rulesComplete: false }),
      after: snapshot([rule()], [testGroup({ externalLabelKeys: [] })]),
    });
    expect(incompleteRuleInventory).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-parsing', side: 'before', scope: 'rules' }],
    });

    const incompleteTestInventory = comparePrometheusAlertTestExternalLabels({
      before: snapshot([rule()], [testGroup()]),
      after: snapshot([rule()], [testGroup({ externalLabelKeys: [] })], {
        testGroupsComplete: false,
      }),
    });
    expect(incompleteTestInventory).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-parsing', side: 'after', scope: 'test-groups' }],
    });

    const incompleteGroup = comparePrometheusAlertTestExternalLabels({
      before: snapshot([rule()], [testGroup({ externalLabelKeys: ['cluster'] })]),
      after: snapshot(
        [rule()],
        [testGroup({ complete: false, externalLabelKeys: [], expectations: [] })],
      ),
    });
    expect(incompleteGroup).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'incomplete-parsing',
          side: 'after',
          scope: 'test-group',
          testFile: 'tests/api_test.yml',
          testGroup: 'prod-us-east',
        },
      ],
    });

    const incompleteRule = comparePrometheusAlertTestExternalLabels({
      before: snapshot([rule()], [testGroup({ externalLabelKeys: ['cluster'] })]),
      after: snapshot([rule({ complete: false })], [testGroup({ externalLabelKeys: [] })]),
    });
    expect(incompleteRule).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'incomplete-parsing',
          side: 'after',
          scope: 'rule',
          rule: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
        },
      ],
    });

    // Incomplete/arbitrary annotation template is inconclusive without hiding definite gaps on complete sibling annotations
    const incompleteAnnotation = comparePrometheusAlertTestExternalLabels({
      before: snapshot(
        [
          rule({
            annotations: [
              annotation('summary', ['cluster']),
              annotation('description', ['region'], { complete: true }),
            ],
          }),
        ],
        [testGroup({ externalLabelKeys: ['cluster', 'region'] })],
      ),
      after: snapshot(
        [
          rule({
            annotations: [
              annotation('summary', ['cluster']),
              annotation('description', [], { complete: false }),
            ],
          }),
        ],
        [testGroup({ externalLabelKeys: ['region'] })],
      ),
    });
    expect(incompleteAnnotation.status).toBe('inconclusive');
    expect(incompleteAnnotation.diagnostics).toEqual([
      {
        code: 'incomplete-parsing',
        side: 'after',
        scope: 'annotation',
        rule: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
        annotation: 'description',
      },
      {
        code: 'missing-external-label',
        rule: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
        annotation: 'summary',
        externalLabel: 'cluster',
        testCase: { file: 'tests/api_test.yml', group: 'prod-us-east', id: 'case-1' },
      },
    ]);

    // Incomplete annotation on `before` prevents claiming a gap in `after` is new
    const incompleteBeforeAnnotation = comparePrometheusAlertTestExternalLabels({
      before: snapshot(
        [rule({ annotations: [annotation('description', [], { complete: false })] })],
        [testGroup({ externalLabelKeys: [] })],
      ),
      after: snapshot(
        [rule({ annotations: [annotation('description', ['cluster'], { complete: true })] })],
        [testGroup({ externalLabelKeys: [] })],
      ),
    });
    expect(incompleteBeforeAnnotation.status).toBe('inconclusive');
    expect(incompleteBeforeAnnotation.diagnostics).toEqual([
      {
        code: 'incomplete-parsing',
        side: 'before',
        scope: 'annotation',
        rule: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
        annotation: 'description',
      },
    ]);
  });

  it('preserves static evidence attribution under the static_tool ceiling and validates provenance', () => {
    const before = snapshot([rule()], [testGroup({ externalLabelKeys: ['cluster'] })]);
    const after = snapshot([rule()], [testGroup({ externalLabelKeys: [] })]);

    const withoutProvenance = comparePrometheusAlertTestExternalLabels({ before, after });
    expect(withoutProvenance.evidenceCeiling).toBe('static_tool');
    expect('evidenceLevel' in withoutProvenance).toBe(false);
    expect('source' in withoutProvenance).toBe(false);
    expect('tier' in withoutProvenance).toBe(false);
    expect('tool' in withoutProvenance).toBe(false);

    const tier0Result = comparePrometheusAlertTestExternalLabels({
      before,
      after,
      provenance: validProvenance,
    });
    expect(tier0Result).toMatchObject({
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 0,
      tool: { name: 'promtool', version: '3.2.1' },
    });

    // Higher provenance tiers never promote evidenceLevel past static_tool
    const tier1Result = comparePrometheusAlertTestExternalLabels({
      before,
      after,
      provenance: { toolName: 'promtool', toolVersion: '3.2.1', tier: 1 },
    });
    expect(tier1Result.evidenceCeiling).toBe('static_tool');
    expect(tier1Result.evidenceLevel).toBe('static_tool');
    expect(tier1Result.tier).toBe(1);

    // Static attribution is preserved even when the comparison is inconclusive
    const inconclusiveWithProvenance = comparePrometheusAlertTestExternalLabels({
      before: snapshot([rule()], [testGroup()], { rulesComplete: false }),
      after,
      provenance: validProvenance,
    });
    expect(inconclusiveWithProvenance).toMatchObject({
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 0,
      tool: { name: 'promtool', version: '3.2.1' },
    });

    // Invalid provenance is rejected with NormalizationError('invalid_provenance')
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before,
        after,
        provenance: { toolName: '  ', toolVersion: '3.2.1', tier: 0 },
      }),
    ).toThrow(NormalizationError);
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before,
        after,
        provenance: { toolName: 'promtool', toolVersion: '3.2.1', tier: 9 as 0 },
      }),
    ).toThrow(NormalizationError);
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before,
        after,
        provenance: null as unknown as TrustedToolProvenance,
      }),
    ).toThrow(NormalizationError);
  });

  it('is deterministic under reordering and rejects raw templates, value maps, malformed paths, and oversized inputs', () => {
    const rule1 = rule({
      file: 'rules/a.yml',
      group: 'a',
      alert: 'AlertA',
      annotations: [annotation('z_note', ['region', 'cluster']), annotation('a_note', ['env'])],
    });
    const rule2 = rule({
      file: 'rules/b.yml',
      group: 'b',
      alert: 'AlertB',
      annotations: [annotation('summary', ['cluster'])],
    });
    const group1 = testGroup({
      file: 'tests/a_test.yml',
      group: 'g1',
      ruleFiles: ['rules/a.yml', 'rules/b.yml'],
      externalLabelKeys: ['cluster', 'env', 'region'],
      expectations: [
        expectation({ id: 'c2', alert: 'AlertB', ruleFile: 'rules/b.yml', ruleGroup: 'b' }),
        expectation({ id: 'c1', alert: 'AlertA', ruleFile: 'rules/a.yml', ruleGroup: 'a' }),
      ],
    });
    const group1After = testGroup({
      file: 'tests/a_test.yml',
      group: 'g1',
      ruleFiles: ['rules/b.yml', 'rules/a.yml'],
      externalLabelKeys: [],
      expectations: [
        expectation({ id: 'c1', alert: 'AlertA', ruleFile: 'rules/a.yml', ruleGroup: 'a' }),
        expectation({ id: 'c2', alert: 'AlertB', ruleFile: 'rules/b.yml', ruleGroup: 'b' }),
      ],
    });

    const first = comparePrometheusAlertTestExternalLabels({
      before: snapshot([rule1, rule2], [group1]),
      after: snapshot([rule2, rule1], [group1After]),
    });
    const second = comparePrometheusAlertTestExternalLabels({
      before: snapshot([rule2, rule1], [group1]),
      after: snapshot([rule1, rule2], [group1After]),
    });
    expect(first).toEqual(second);
    expect(first.diagnostics).toHaveLength(4);

    // Rejects raw template syntax or label values masquerading as label keys
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before: snapshot(
          [rule({ annotations: [annotation('description', ['{{ $externalLabels.cluster }}'])] })],
          [testGroup()],
        ),
        after: snapshot([rule()], [testGroup()]),
      }),
    ).toThrow();
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before: snapshot([rule()], [testGroup({ externalLabelKeys: ['cluster=prod-secret'] })]),
        after: snapshot([rule()], [testGroup()]),
      }),
    ).toThrow();

    // Rejects extra value-carrying fields so raw templates or label values cannot be passed silently
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before: snapshot(
          [rule()],
          [
            {
              ...testGroup(),
              externalLabels: { cluster: 'secret-value' },
            } as unknown as PromtoolTestGroupExternalLabels,
          ],
        ),
        after: snapshot([rule()], [testGroup()]),
      }),
    ).toThrow();

    // Rejects traversal/absolute paths, duplicate keys, duplicate groups, duplicate expectations
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before: snapshot([rule({ file: '../secret.yml' })], [testGroup()]),
        after: snapshot([rule()], [testGroup()]),
      }),
    ).toThrow();
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before: snapshot([rule()], [testGroup({ externalLabelKeys: ['cluster', 'cluster'] })]),
        after: snapshot([rule()], [testGroup()]),
      }),
    ).toThrow();
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before: snapshot([rule()], [testGroup(), testGroup()]),
        after: snapshot([rule()], [testGroup()]),
      }),
    ).toThrow();
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before: snapshot(
          [rule()],
          [testGroup({ expectations: [expectation({ id: 'dup' }), expectation({ id: 'dup' })] })],
        ),
        after: snapshot([rule()], [testGroup()]),
      }),
    ).toThrow();

    // Enforces collection bounds
    const oversizedRules: PrometheusAlertRuleExternalLabelInventory = {
      complete: true,
      rules: Array.from({ length: 2_001 }, (_, i) => rule({ alert: `Alert${i}` })),
    };
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before: { rules: oversizedRules, testGroups: { complete: true, testGroups: [] } },
        after: snapshot([], []),
      }),
    ).toThrow();

    const oversizedGroups: PromtoolTestGroupInventory = {
      complete: true,
      testGroups: Array.from({ length: 2_001 }, (_, i) =>
        testGroup({ group: `group-${i}`, expectations: [] }),
      ),
    };
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before: { rules: { complete: true, rules: [] }, testGroups: oversizedGroups },
        after: snapshot([], []),
      }),
    ).toThrow();

    // Rejects sparse arrays and non-object root input
    const sparseRules = new Array<PrometheusAlertRuleExternalLabels>(1);
    expect(() =>
      comparePrometheusAlertTestExternalLabels({
        before: {
          rules: { complete: true, rules: sparseRules },
          testGroups: { complete: true, testGroups: [] },
        },
        after: snapshot([], []),
      }),
    ).toThrow();
    expect(() =>
      comparePrometheusAlertTestExternalLabels(
        null as unknown as PrometheusAlertTestExternalLabelsInput,
      ),
    ).toThrow();
  });
});
