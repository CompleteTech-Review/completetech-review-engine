import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  comparePrometheusAlertLabelOverrides,
  type PrometheusAlertLabelOverrideChange,
  type PrometheusAlertLabelOverrideSource,
  type PrometheusAlertLabelOverridesInput,
} from '../src/prometheus-alert-label-overrides.js';

type DeterminateExpectation = {
  outcome: 'determinate';
  validatorVersion: string;
  status: 'complete';
  truncated: boolean;
  changes: PrometheusAlertLabelOverrideChange[];
};

type UnknownExpectation = {
  outcome: 'unknown';
  validatorVersion: string;
  status: 'inconclusive';
  truncated: boolean;
  changes: [];
};

type CorpusCase = PrometheusAlertLabelOverridesInput & {
  id: string;
  description: string;
  redactedTokens: string[];
  expected: DeterminateExpectation | UnknownExpectation;
};

type CorpusFile = {
  version: number;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/alert-label-shadow-corpus-v1/corpus.json', import.meta.url),
);

const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as CorpusFile;

const expectedCaseIds = [
  'clean-equal-level-transfer',
  'dynamic-shadowed-group-declaration',
  'dynamic-winning-declaration',
  'incomplete-after-group',
  'incomplete-before-inventory',
  'new-override-preserves-effective-value',
  'same-group-name-different-files',
  'shared-group-label-sibling-outcomes',
];

function sourceKey(source?: PrometheusAlertLabelOverrideSource) {
  if (!source) return null;
  return [
    source.level,
    source.file,
    source.group,
    source.alert ?? null,
    source.location.line,
    source.location.column,
  ];
}

function changeKey(caseId: string, change: PrometheusAlertLabelOverrideChange): string {
  return JSON.stringify([
    caseId,
    change.code,
    change.file,
    change.group,
    change.alert,
    change.label,
    sourceKey(change.beforeWinner),
    sourceKey(change.afterWinner),
    sourceKey(change.groupBefore),
    sourceKey(change.groupAfter),
  ]);
}

function scoreChanges(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = unmatched.indexOf(item);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

describe('alert label shadow corpus v1', () => {
  it('replays all synthetic cases and checks exact diagnostics, provenance, redaction and unknowns', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    const expectedAllKeys: string[] = [];
    const actualAllKeys: string[] = [];
    const expectedRoutingKeys: string[] = [];
    const actualRoutingKeys: string[] = [];
    const expectedShadowedKeys: string[] = [];
    const actualShadowedKeys: string[] = [];
    const unknownCases: Array<{ id: string; status: string }> = [];

    for (const item of corpus.cases) {
      const input: PrometheusAlertLabelOverridesInput = {
        before: item.before,
        after: item.after,
        routingKeys: item.routingKeys,
      };
      const inputSnapshot = structuredClone(input);

      const result = comparePrometheusAlertLabelOverrides(input);
      expect(input, `${item.id}: input must not be mutated`).toEqual(inputSnapshot);

      const serialized = JSON.stringify(result);
      for (const token of item.redactedTokens) {
        expect(serialized, `${item.id}: must not expose ${token}`).not.toContain(token);
      }

      expect(result, `${item.id}: exact output`).toEqual({
        validatorVersion: item.expected.validatorVersion,
        status: item.expected.status,
        changes: item.expected.changes,
        truncated: item.expected.truncated,
      });

      if (item.expected.outcome === 'unknown') {
        unknownCases.push({ id: item.id, status: result.status });
        continue;
      }

      for (const change of item.expected.changes) {
        const key = changeKey(item.id, change);
        expectedAllKeys.push(key);
        if (change.code === 'routing-change') expectedRoutingKeys.push(key);
        if (change.code === 'shadowed-group-change') expectedShadowedKeys.push(key);
      }
      for (const change of result.changes) {
        const key = changeKey(item.id, change);
        actualAllKeys.push(key);
        if (change.code === 'routing-change') actualRoutingKeys.push(key);
        if (change.code === 'shadowed-group-change') actualShadowedKeys.push(key);
      }
    }

    const allMetrics = scoreChanges(expectedAllKeys, actualAllKeys);
    const routingMetrics = scoreChanges(expectedRoutingKeys, actualRoutingKeys);
    const shadowedMetrics = scoreChanges(expectedShadowedKeys, actualShadowedKeys);
    console.info('Alert label shadow corpus scores', {
      allMetrics,
      routingMetrics,
      shadowedMetrics,
      unknownCases,
    });

    expect(allMetrics).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(routingMetrics).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(shadowedMetrics).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownCases).toEqual([
      { id: 'dynamic-winning-declaration', status: 'inconclusive' },
      { id: 'incomplete-before-inventory', status: 'inconclusive' },
      { id: 'incomplete-after-group', status: 'inconclusive' },
    ]);
  });

  it('never counts shadowed group edits as effective routing regressions and fails on missed or spurious routing changes', () => {
    const determinateCases = corpus.cases.filter(
      (item): item is CorpusCase & { expected: DeterminateExpectation } =>
        item.expected.outcome === 'determinate',
    );
    const expectedRoutingKeys = determinateCases.flatMap((item) =>
      item.expected.changes
        .filter((change) => change.code === 'routing-change')
        .map((change) => changeKey(item.id, change)),
    );
    const actualRoutingKeys = determinateCases.flatMap((item) =>
      comparePrometheusAlertLabelOverrides({
        before: item.before,
        after: item.after,
        routingKeys: item.routingKeys,
      })
        .changes.filter((change) => change.code === 'routing-change')
        .map((change) => changeKey(item.id, change)),
    );

    const missedRoutingChange = actualRoutingKeys.slice(1);
    expect(scoreChanges(expectedRoutingKeys, missedRoutingChange)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });

    const misclassifiedShadowedEdit = [
      ...actualRoutingKeys,
      changeKey('new-override-preserves-effective-value', {
        code: 'routing-change',
        file: 'alerts/billing.yml',
        group: 'billing',
        alert: 'InvoiceLag',
        label: 'team',
        beforeWinner: {
          level: 'group',
          file: 'alerts/billing.yml',
          group: 'billing',
          location: { line: 4, column: 5 },
        },
        afterWinner: {
          level: 'alert',
          file: 'alerts/billing.yml',
          group: 'billing',
          alert: 'InvoiceLag',
          location: { line: 18, column: 7 },
        },
      }),
    ];
    expect(scoreChanges(expectedRoutingKeys, misclassifiedShadowedEdit)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precision: 0.75,
      recall: 1,
    });
  });
});
