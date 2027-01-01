import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareAnalyticsRequiredPropertyAdditions,
  type AnalyticsRequiredPropertyAdditionsInput,
  type AnalyticsRequiredPropertyAdditionsResult,
  type AnalyticsRequiredPropertyFinding,
} from '../src/analytics-required-property-additions.js';

const groups = ['newObligations', 'newlyProvenOmissions', 'persistentFailures'] as const;
type Group = (typeof groups)[number];
type Label = {
  siteId: string;
  event?: string;
  property?: string;
  code: AnalyticsRequiredPropertyFinding['diagnostic']['code'];
  reason?: string;
};
type Case = {
  id: string;
  input: AnalyticsRequiredPropertyAdditionsInput;
  expectedStatus: AnalyticsRequiredPropertyAdditionsResult['status'];
  expected: Record<Group, Label[]>;
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/analytics-required-callers-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  checkerVersion: string;
  cases: Case[];
  invalidCases: {
    id: string;
    input: AnalyticsRequiredPropertyAdditionsInput;
    expectedError: string;
  }[];
};

function replay(item: Case) {
  const result = compareAnalyticsRequiredPropertyAdditions(item.input);
  expect(result.validatorVersion).toBe(corpus.checkerVersion);
  expect(result.evidenceLevel).toBe('model_inferred');
  expect(result.status, item.id).toBe(item.expectedStatus);
  return result;
}

function observe(
  item: Case,
  result: AnalyticsRequiredPropertyAdditionsResult,
  group: Group,
): Label[] {
  // Locations belong to one revision. Only the caller's siteId follows it across moves.
  const sites =
    group === 'newlyProvenOmissions' ? item.input.afterEmissions : item.input.beforeEmissions;
  return result[group].map(({ siteId, diagnostic }) => {
    const { path, line, evidenceLevel, ...detail } = diagnostic;
    expect(evidenceLevel).toBe('model_inferred');
    const site = sites.find((entry) => entry.siteId === siteId);
    expect(site, item.id).toMatchObject({ event: detail.event, path, line });
    return { siteId, ...detail };
  });
}

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('JourneyWise required analytics callers corpus v1', () => {
  it('preserves the case inventory and follows each retained site across line moves', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'already-invalid',
      'coordinated-update',
      'dynamic-spread',
      'mixed-rollout',
      'supplied-in-advance',
    ]);
    for (const { id, input } of corpus.cases) {
      for (const before of input.beforeEmissions) {
        const after = input.afterEmissions.find((site) => site.siteId === before.siteId);
        expect(after?.event, id).toBe(before.event);
        expect(after?.line, id).not.toBe(before.line);
      }
    }
  });

  it('scores obligations, confirmed omissions and persistent failures independently', () => {
    const complete = corpus.cases
      .filter((item) => item.expectedStatus === 'complete')
      .map((item) => ({ item, result: replay(item) }));
    expect(complete).toHaveLength(4);
    const counts = { newObligations: 9, newlyProvenOmissions: 4, persistentFailures: 1 };
    for (const group of groups) {
      const actual = complete.flatMap(({ item, result }) =>
        observe(item, result, group).map((label) => ({ ...label, caseId: item.id })),
      );
      const expected = complete.flatMap(({ item }) =>
        item.expected[group].map((label) => ({ ...label, caseId: item.id })),
      );
      expect(
        actual.every(({ code }) => code === 'missing-required-property'),
        group,
      ).toBe(true);
      const measured = score(actual, expected);
      console.info(group, measured);
      expect(measured, group).toEqual({
        truePositives: counts[group],
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
    }
  });

  it('checks the unresolved spread in both revisions outside the confirmed scores', () => {
    const unknown = corpus.cases.filter((item) => item.expectedStatus === 'inconclusive');
    expect(unknown.map(({ id }) => id)).toEqual(['dynamic-spread']);
    const item = unknown[0]!;
    const result = replay(item);
    for (const group of groups) {
      const observations = observe(item, result, group);
      expect(observations).toHaveLength(group === 'persistentFailures' ? 0 : 1);
      expect(observations).toEqual(item.expected[group]);
      for (const label of observations) {
        expect(label).toMatchObject({ code: 'inconclusive', reason: 'dynamic-properties' });
      }
    }
  });

  it('rejects an after-only caller before scoring the inventory', () => {
    expect(corpus.invalidCases.map(({ id }) => id)).toEqual(['new-caller']);
    const { input, expectedError } = corpus.invalidCases[0]!;
    const control = corpus.cases.find(({ id }) => id === 'coordinated-update')!;
    const afterEmissions = input.afterEmissions.filter(({ siteId }) => siteId !== 'quick-buy');
    expect(input.afterEmissions).toHaveLength(afterEmissions.length + 1);
    expect({ ...input, afterEmissions }).toEqual(control.input);
    expect(() => compareAnalyticsRequiredPropertyAdditions(input)).toThrow(
      new Error(expectedError),
    );
  });

  it.each([{ event: 'checkout_started' }, { property: 'channel' }, { siteId: 'retry' }])(
    'counts a substituted omission label %o as one miss and one extra',
    (substitution) => {
      const item = corpus.cases.find(({ id }) => id === 'mixed-rollout')!;
      const actual = observe(item, replay(item), 'newlyProvenOmissions');
      const altered = item.expected.newlyProvenOmissions.map((label) =>
        label.siteId === 'express' && label.property === 'currency'
          ? { ...label, ...substitution }
          : label,
      );
      expect(score(actual, altered)).toEqual({
        truePositives: 2,
        extras: 1,
        misses: 1,
        precision: 2 / 3,
        recall: 2 / 3,
      });
    },
  );

  it('counts a repeated observation as an extra once its label has been matched', () => {
    const item = corpus.cases.find(({ id }) => id === 'mixed-rollout')!;
    const actual = observe(item, replay(item), 'newlyProvenOmissions');
    expect(score([...actual, actual[0]!], item.expected.newlyProvenOmissions)).toEqual({
      truePositives: 3,
      extras: 1,
      misses: 0,
      precision: 3 / 4,
      recall: 1,
    });
  });
});
