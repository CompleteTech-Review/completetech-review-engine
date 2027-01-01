import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  comparePrometheusAlertLabelPermutations,
  type PrometheusAlertPermutationParticipant,
} from '../src/prometheus-alert-label-permutations.js';
import type { PrometheusAlertInventory } from '../src/prometheus-alert-labels.js';

type Fixture = {
  id: string;
  before: PrometheusAlertInventory;
  after: PrometheusAlertInventory;
  expected: { status: 'complete' | 'inconclusive'; cycles: string[][]; uncertainty: boolean };
};
const corpus = JSON.parse(
  readFileSync(
    fileURLToPath(
      new URL(
        '../../../fixtures/evaluation/prometheus-alert-label-permutations-v1/corpus.json',
        import.meta.url,
      ),
    ),
    'utf8',
  ),
) as { version: number; routingKeys: string[]; cases: Fixture[] };

const cycleKey = (participants: readonly PrometheusAlertPermutationParticipant[]) =>
  JSON.stringify(participants.map((item) => item.alert).sort());

describe('Prometheus alert routing label permutations', () => {
  it('replays the seeded and clean corpus with independent local precision and recall', () => {
    expect(corpus.version).toBe(1);
    const expected: string[] = [];
    const predicted: string[] = [];
    let uncertain = 0;
    for (const fixture of corpus.cases) {
      const result = comparePrometheusAlertLabelPermutations({
        before: fixture.before,
        after: fixture.after,
        routingKeys: corpus.routingKeys,
      });
      expect(result.status, fixture.id).toBe(fixture.expected.status);
      const cycles = result.diagnostics.filter((item) => item.code === 'routing-exchange-cycle');
      expect(cycles.map((item) => cycleKey(item.participants)).sort(), fixture.id).toEqual(
        fixture.expected.cycles.map((items) => JSON.stringify(items.slice().sort())).sort(),
      );
      expect(result.status === 'inconclusive', fixture.id).toBe(fixture.expected.uncertainty);
      if (fixture.expected.uncertainty) {
        uncertain += 1;
        const codes = result.diagnostics.map((item) => item.code);
        if (fixture.id === 'ambiguous-repeated-tuple')
          expect(codes, fixture.id).toContain('ambiguous-repeated-tuple');
        if (fixture.id === 'dynamic-routing-label')
          expect(codes, fixture.id).toContain('dynamic-routing-label');
        continue;
      }
      expected.push(
        ...fixture.expected.cycles.map((items) => JSON.stringify(items.slice().sort())),
      );
      predicted.push(...cycles.map((item) => cycleKey(item.participants)));
    }
    const expectedSet = new Set(expected);
    const predictedSet = new Set(predicted);
    const truePositives = [...predictedSet].filter((item) => expectedSet.has(item)).length;
    const precision = predictedSet.size ? truePositives / predictedSet.size : 1;
    const recall = expectedSet.size ? truePositives / expectedSet.size : 1;
    expect({ precision, recall }).toEqual({ precision: 1, recall: 1 });
    console.info(
      `prometheus-alert-label-permutations-v1: cases=${corpus.cases.length}, uncertainty=${uncertain}, precision=${precision.toFixed(3)}, recall=${recall.toFixed(3)}`,
    );
  });

  it('is invariant to rule and label order and excludes literal values from reports', () => {
    const fixture = corpus.cases.find((item) => item.id === 'seeded-two-alert-swap')!;
    const first = comparePrometheusAlertLabelPermutations({
      ...fixture,
      routingKeys: corpus.routingKeys,
    });
    const second = comparePrometheusAlertLabelPermutations({
      before: {
        ...fixture.before,
        rules: [...fixture.before.rules]
          .reverse()
          .map((item) => ({ ...item, labels: [...item.labels].reverse() })),
      },
      after: {
        ...fixture.after,
        rules: [...fixture.after.rules]
          .reverse()
          .map((item) => ({ ...item, labels: [...item.labels].reverse() })),
      },
      routingKeys: corpus.routingKeys,
    });
    expect(first).toEqual(second);
    const serialized = JSON.stringify(first);
    expect(serialized).not.toContain('pager-a');
    expect(serialized).not.toContain('pager-b');
  });

  it('keeps incomplete extraction inconclusive and never reports a cycle', () => {
    const fixture = corpus.cases.find((item) => item.id === 'incomplete-rule-group')!;
    const result = comparePrometheusAlertLabelPermutations({
      ...fixture,
      routingKeys: corpus.routingKeys,
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-extraction',
        file: 'rules/partial.yml',
        group: 'production',
        alert: 'Partial',
      },
    ]);
  });
});
