import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareJourneyRequiredInputDeadends,
  type JourneyRequiredInputDeadendFinding,
  type JourneyRequiredInputRevision,
} from '../src/journey-required-input-deadend.js';

interface FindingLabel {
  readonly flowId: string;
  readonly stateId: string;
  readonly actionId: string;
  readonly field: string;
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly previous: JourneyRequiredInputRevision;
  readonly head: JourneyRequiredInputRevision;
  readonly labels: {
    readonly scorable: boolean;
    readonly expectedFindings: readonly FindingLabel[];
  };
}

const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/required-input-deadends-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as { readonly version: number; readonly cases: readonly CorpusCase[] };

const findingKey = (finding: FindingLabel) =>
  JSON.stringify([finding.flowId, finding.stateId, finding.actionId, finding.field]);

function assertUniqueCases(cases: readonly CorpusCase[]): void {
  const ids = new Set<string>();
  for (const example of cases) {
    if (ids.has(example.id)) throw new Error(`repeated corpus case id: ${example.id}`);
    ids.add(example.id);
  }
}

function score(
  expected: readonly FindingLabel[],
  observed: readonly JourneyRequiredInputDeadendFinding[],
) {
  const remaining = new Map<string, number>();
  for (const finding of expected) {
    const key = findingKey(finding);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }

  let truePositives = 0;
  let falsePositives = 0;
  for (const finding of observed) {
    const key = findingKey(finding);
    const count = remaining.get(key) ?? 0;
    if (count === 0) {
      falsePositives += 1;
    } else {
      truePositives += 1;
      if (count === 1) remaining.delete(key);
      else remaining.set(key, count - 1);
    }
  }

  const falseNegatives = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives === 0
        ? null
        : truePositives / (truePositives + falsePositives),
    recall:
      truePositives + falseNegatives === 0
        ? null
        : truePositives / (truePositives + falseNegatives),
  };
}

function assertWitnesses(
  revision: JourneyRequiredInputRevision,
  findings: readonly JourneyRequiredInputDeadendFinding[],
): void {
  const flows = new Map(revision.flows.map((flow) => [flow.id, flow]));
  for (const finding of findings) {
    const flow = flows.get(finding.flowId);
    expect(flow, `${finding.flowId}: witness flow exists`).toBeDefined();
    expect(finding.witnessPath[0], `${finding.flowId}: witness starts at entry`).toBe(
      flow!.startStateId,
    );
    expect(finding.witnessPath.at(-1), `${finding.flowId}: witness reaches labeled step`).toBe(
      finding.stateId,
    );
    for (let index = 0; index < finding.witnessPath.length - 1; index += 1) {
      const from = finding.witnessPath[index]!;
      const to = finding.witnessPath[index + 1]!;
      expect(
        flow!.edges.some((edge) => edge.from === from && edge.to === to),
        `${finding.flowId}: declared transition ${from} -> ${to}`,
      ).toBe(true);
    }
  }
}

describe('required-input dead-end corpus v1', () => {
  it('replays labeled local flows, validates witnesses, and scores exact findings one to one', () => {
    expect(corpus.version).toBe(1);
    assertUniqueCases(corpus.cases);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'shared-downstream-cycle-and-flow-scoped-actions',
      'restored-field-preexisting-and-unreachable-clean',
      'incomplete-flow-does-not-hide-independent-result',
    ]);

    const summaries = corpus.cases.map((example) => {
      const { labels: _labels, ...input } = example;
      const result = compareJourneyRequiredInputDeadends(input);
      assertWitnesses(input.head, result.findings);
      return { id: example.id, ...score(example.labels.expectedFindings, result.findings) };
    });

    expect(summaries).toEqual([
      {
        id: 'shared-downstream-cycle-and-flow-scoped-actions',
        truePositives: 2,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
      },
      {
        id: 'restored-field-preexisting-and-unreachable-clean',
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        precision: null,
        recall: null,
      },
      {
        id: 'incomplete-flow-does-not-hide-independent-result',
        truePositives: 1,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
      },
    ]);
    const aggregate = summaries.reduce(
      (totals, item) => ({
        truePositives: totals.truePositives + item.truePositives,
        falsePositives: totals.falsePositives + item.falsePositives,
        falseNegatives: totals.falseNegatives + item.falseNegatives,
      }),
      { truePositives: 0, falsePositives: 0, falseNegatives: 0 },
    );
    expect(aggregate).toEqual({ truePositives: 3, falsePositives: 0, falseNegatives: 0 });
    expect(aggregate.truePositives / (aggregate.truePositives + aggregate.falsePositives)).toBe(1);
    expect(aggregate.truePositives / (aggregate.truePositives + aggregate.falseNegatives)).toBe(1);

    const cleanCase = corpus.cases.find(
      ({ id }) => id === 'restored-field-preexisting-and-unreachable-clean',
    )!;
    const { labels: _labels, ...cleanInput } = cleanCase;
    expect(compareJourneyRequiredInputDeadends(cleanInput).findings).toEqual([]);
  });

  it('treats duplicate observations as false positives after a one-to-one label match', () => {
    const example = corpus.cases[0]!;
    const { labels: _labels, ...input } = example;
    const findings = compareJourneyRequiredInputDeadends(input).findings;
    expect(score(example.labels.expectedFindings, [...findings, findings[0]!])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
