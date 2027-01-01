import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareI18nextNestingNamespaceFit,
  type I18nextNestingNamespaceFitCheck,
  type I18nextNestingNamespaceFitInput,
} from '../src/i18next-nesting-namespace-fit.js';

interface CorpusCase {
  id: string;
  input: I18nextNestingNamespaceFitInput;
  expected: I18nextNestingNamespaceFitCheck[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/namespace-shadowing-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  provenance: { status: string; source: string; runtime: string; localeData: string };
  cases: CorpusCase[];
};

function sameRecord(left: object, right: object): boolean {
  return (
    JSON.stringify(Object.entries(left).sort(([a], [b]) => a.localeCompare(b))) ===
    JSON.stringify(Object.entries(right).sort(([a], [b]) => a.localeCompare(b)))
  );
}

function score(
  actual: readonly I18nextNestingNamespaceFitCheck[],
  expected: readonly I18nextNestingNamespaceFitCheck[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const check of actual) {
    const index = remaining.findIndex((label) => sameRecord(label, check));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

describe('LocaleGuard namespace shadowing corpus v1', () => {
  it('replays independent labels and reports conclusive and unresolved counts separately', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.provenance).toEqual({
      status: 'synthetic',
      source: 'hand-authored normalized translation inventories',
      runtime: 'none',
      localeData: 'none',
    });
    expect(corpus.cases.length).toBeGreaterThan(0);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const observed: I18nextNestingNamespaceFitCheck[] = [];
    const expected: I18nextNestingNamespaceFitCheck[] = [];
    let unresolvedActual = 0;
    let unresolvedExpected = 0;
    for (const item of corpus.cases) {
      const checks = compareI18nextNestingNamespaceFit(item.input).checks;
      expect(checks.length, item.id).toBe(item.expected.length);
      for (const [index, check] of checks.entries()) {
        expect(check.from, `${item.id}: originating message`).toEqual(item.expected[index]!.from);
      }
      const conclusiveChecks = checks.filter(({ status }) => status !== 'inconclusive');
      const conclusiveLabels = item.expected.filter(({ status }) => status !== 'inconclusive');
      unresolvedActual += checks.length - conclusiveChecks.length;
      unresolvedExpected += item.expected.length - conclusiveLabels.length;
      const result = score(conclusiveChecks, conclusiveLabels);
      expect(result.falsePositives, `${item.id}: unexpected conclusive checks`).toBe(0);
      expect(result.misses, `${item.id}: missed conclusive labels`).toBe(0);
      observed.push(...conclusiveChecks);
      expected.push(...conclusiveLabels);
    }

    const metrics = score(observed, expected);
    console.info(`conclusive labels: ${JSON.stringify(metrics)}`);
    console.info(
      `unresolved cases: ${JSON.stringify({ actual: unresolvedActual, expected: unresolvedExpected })}`,
    );
    expect(metrics).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unresolvedActual).toBe(2);
    expect(unresolvedExpected).toBe(2);
  });

  it('ignores inventory row order while explicit lookup order changes the verdict', () => {
    const shadow = corpus.cases.find(
      ({ id }) => id === 'earlier-namespace-shadows-identical-nested-target',
    );
    const corrected = corpus.cases.find(
      ({ id }) => id === 'corrected-order-selects-intended-target',
    );
    expect(shadow).toBeDefined();
    expect(corrected).toBeDefined();
    const baseline = compareI18nextNestingNamespaceFit(shadow!.input);
    expect(
      compareI18nextNestingNamespaceFit({
        ...shadow!.input,
        sourceNamespaces: [...shadow!.input.sourceNamespaces].reverse(),
        translatedNamespaces: [...shadow!.input.translatedNamespaces].reverse(),
        edges: [...shadow!.input.edges].reverse(),
      }),
    ).toEqual(baseline);

    const changedOrderInput = {
      ...shadow!.input,
      edges: shadow!.input.edges.map((edge) => ({
        ...edge,
        ...(edge.kind !== 'dynamic'
          ? { namespaceLookupOrder: ['partial', 'common', 'billing'] }
          : {}),
      })),
    };
    expect(baseline.checks).toEqual(shadow!.expected);
    expect(compareI18nextNestingNamespaceFit(changedOrderInput).checks).toEqual([
      {
        from: shadow!.expected[0]!.from,
        target: shadow!.expected[0]!.target,
        status: 'inconclusive',
        reason: 'incomplete-translated-inventory',
      },
    ]);
    expect(compareI18nextNestingNamespaceFit(corrected!.input).checks).toEqual(corrected!.expected);
  });

  it('does not let a perturbed target label match and consumes labels one to one', () => {
    const item = corpus.cases.find(
      ({ id }) => id === 'earlier-namespace-shadows-identical-nested-target',
    );
    expect(item).toBeDefined();
    const actual = compareI18nextNestingNamespaceFit(item!.input).checks;
    const altered = item!.expected.map((check) =>
      check.status === 'shadowed-target'
        ? { ...check, resolvedNamespace: 'wrong-namespace' }
        : check,
    );
    expect(score(actual, altered)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([...actual, ...actual], item!.expected)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
    });
  });
});
