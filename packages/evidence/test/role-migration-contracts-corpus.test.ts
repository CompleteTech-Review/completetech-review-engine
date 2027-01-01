import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  evaluateAriaRoleChangeImpact,
  type AriaRoleChangeElement,
  type AriaRoleChangeImpactInput,
  type AriaRoleChangeImpactResult,
  type AriaRoleChangeObservation,
} from '../src/aria-role-change-impact.js';

interface CorpusCase extends Pick<AriaRoleChangeImpactInput, 'base' | 'head'> {
  id: string;
  expected: Pick<AriaRoleChangeImpactResult, 'status' | 'observations' | 'incomplete'>;
}

const path = new URL(
  '../../../fixtures/evaluation/role-migration-contracts-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
  version: number;
  mapping: AriaRoleChangeImpactInput['mapping'];
  cases: CorpusCase[];
};

function replay({ base, head }: CorpusCase) {
  return evaluateAriaRoleChangeImpact({ mapping: corpus.mapping, base, head });
}

function identity({ document, treeScope, elementId }: AriaRoleChangeElement) {
  return JSON.stringify([document, treeScope, elementId]);
}

function score(
  actual: readonly AriaRoleChangeObservation[],
  expected: readonly AriaRoleChangeObservation[],
) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

describe('AccessFirst role migration contracts corpus v1', () => {
  it('retains the same attributes on each scoped control, including across a role exchange', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.mapping.version).toBe('role-migration-contracts-v1');
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'compatible-exchange',
      'exchange-button-switch',
      'incomplete-base',
      'incomplete-head',
      'independent-roots',
      'introduced-beside-existing',
      'pre-existing-violations',
    ]);

    for (const { id, base, head } of corpus.cases) {
      const before = new Map(base.map((element) => [identity(element), element]));
      expect(before.size, id).toBe(base.length);
      expect(head.map(identity).sort(), id).toEqual([...before.keys()].sort());
      let roleChanges = 0;
      for (const element of head) {
        const previous = before.get(identity(element))!;
        if (previous.role !== element.role) roleChanges++;
        expect(element.observedAttributes, id).toEqual(previous.observedAttributes);
      }
      expect(roleChanges, id).toBeGreaterThan(0);
    }

    const swap = corpus.cases.find(({ id }) => id === 'exchange-button-switch')!;
    const roles = (elements: readonly AriaRoleChangeElement[]) =>
      Object.fromEntries(elements.map(({ elementId, role }) => [elementId, role]));
    expect(roles(swap.base)).toEqual({ mute: 'button', alerts: 'switch' });
    expect(roles(swap.head)).toEqual({ mute: 'switch', alerts: 'button' });
    for (const snapshot of [swap.base, swap.head]) {
      expect(snapshot.flatMap((element) => element.observedAttributes).sort()).toEqual([
        'aria-checked',
        'aria-pressed',
      ]);
    }
  });

  it('scores introduced violations one to one and checks coverage and ordered WCAG references', () => {
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    let incompleteElements = 0;
    for (const item of corpus.cases) {
      const { id, expected } = item;
      const result = replay(item);
      expect(result.mappingVersion, id).toBe(corpus.mapping.version);
      expect(result.evidenceCeiling, id).toBe('static_tool');
      expect(result.status, id).toBe(expected.status);
      expect(result.incomplete, id).toEqual(expected.incomplete);
      expect(result.incompleteElements, id).toBe(expected.incomplete.length);
      incompleteElements += result.incompleteElements;

      for (const label of expected.observations) {
        const role = corpus.mapping.roles.find((entry) => entry.role === label.role)!;
        const rules =
          label.violation === 'missing_required_attribute' ? role.required : role.prohibited;
        const rule = rules.find(({ name }) => name === label.attribute);
        expect(label.wcag, id).toEqual(rule?.wcag);
      }

      const measured = score(result.observations, expected.observations);
      expect(measured, id).toEqual({
        truePositives: expected.observations.length,
        extras: 0,
        misses: 0,
      });
      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
    }

    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    const metrics = { ...totals, precision, recall, incompleteElements };
    console.info('AccessFirst role migration corpus v1', metrics);
    expect(metrics).toEqual({
      truePositives: 8,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
      incompleteElements: 2,
    });
  });

  it.each([
    { document: 'offers.html' },
    { treeScope: 'shadow:summary' },
    { elementId: 'other' },
    { attribute: 'aria-pressed' },
    { violation: 'prohibited_attribute' },
    { wcag: ['1.3.1', '4.1.2'] },
  ] satisfies Partial<AriaRoleChangeObservation>[])(
    'charges one miss and one extra for a single substituted label %j',
    (change) => {
      const item = corpus.cases.find(({ id }) => id === 'independent-roots')!;
      const actual = replay(item).observations;
      const substituted = item.expected.observations.map((label) =>
        label.document === 'catalog.html' ? { ...label, ...change } : label,
      );
      expect(substituted).toHaveLength(actual.length);
      expect(score(actual, substituted)).toEqual({ truePositives: 1, extras: 1, misses: 1 });
    },
  );
});
