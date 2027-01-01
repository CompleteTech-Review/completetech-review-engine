import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  detectGherkinBackgroundInheritanceLoss,
  GHERKIN_BACKGROUND_INHERITANCE_LOSS_VERSION,
} from '../src/gherkin-background-inheritance-loss.js';
import type { RequirementTraceReference } from '../src/requirement-trace-links.js';

type Label = {
  scenarioId: string;
  stepId: string;
  beforeLine: number;
  afterLine: number;
  targets: RequirementTraceReference[];
};
type Case = {
  id: string;
  linkedTargets: Array<RequirementTraceReference & { source: string }>;
  before: Parameters<typeof detectGherkinBackgroundInheritanceLoss>[0]['before'];
  after: Parameters<typeof detectGherkinBackgroundInheritanceLoss>[0]['after'];
  expected: Label[];
  indeterminate: Array<{ scenarioId: string; reason: string }>;
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  cases: Case[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/shared-background-fanout-v1/corpus.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

function identity(label: Label): string {
  return JSON.stringify([
    label.scenarioId,
    label.stepId,
    label.beforeLine,
    label.afterLine,
    [...label.targets].sort((a, b) => a.identifier.localeCompare(b.identifier)),
  ]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(identity(label));
    if (index === -1) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall:
      truePositives + falseNegatives ? truePositives / (truePositives + falseNegatives) : null,
  };
}

function observe(entry: Case) {
  const result = detectGherkinBackgroundInheritanceLoss({
    before: entry.before,
    after: entry.after,
    correspondenceComplete: true,
    linkedTargets: entry.linkedTargets,
  });
  return {
    result,
    labels: result.losses.map((loss) => ({
      scenarioId: loss.scenarioId,
      stepId: loss.lostSteps[0]!.id,
      beforeLine: loss.lostSteps[0]!.line,
      afterLine: loss.after.line,
      targets: result.correlation.resolved
        .filter((link) => link.line === loss.after.line)
        .map(({ kind, identifier }) => ({ kind, identifier })),
    })),
  };
}

describe('SpecTrace shared background fanout corpus v1', () => {
  it('measures detector output against exact descendant and authorized target labels', () => {
    expect(corpus).toMatchObject({
      schemaVersion: 1,
      corpusId: 'shared-background-fanout-v1',
      agentId: 'spectrace',
      checkerVersion: GHERKIN_BACKGROUND_INHERITANCE_LOSS_VERSION,
    });
    expect(corpus.cases).toHaveLength(1);
    const [entry] = corpus.cases;
    expect(entry).toBeDefined();
    const observed = observe(entry!);
    expect(observed.result.status).toBe('complete');
    expect(observed.result.losses).toEqual([]);
    expect(score(entry!.expected, observed.labels)).toEqual({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 2,
      precision: null,
      recall: 0,
    });
    expect(entry!.expected.map((label) => [label.afterLine, label.targets[0]?.identifier])).toEqual(
      [
        [43, 'acme/roadmap/REQ-12'],
        [45, 'acme/shop#52'],
      ],
    );
    expect(
      observed.result.comparisons.find((item) => item.scenarioId === 'alpha-stable')?.beforeSetup,
    ).toContain('setup-equivalent');
    expect(
      observed.result.comparisons.find((item) => item.scenarioId === 'alpha-stable')?.afterSetup,
    ).toContain('setup-equivalent');
    expect(
      observed.result.comparisons.find((item) => item.scenarioId === 'gamma-restored')?.afterSetup,
    ).toContain('account-ready');
    expect(observed.result.losses.some((loss) => loss.scenarioId === 'gamma-restored')).toBe(false);
  });

  it('keeps incomplete Rule membership indeterminate and outside precision and recall', () => {
    const entry = corpus.cases[0]!;
    const partialAfter = structuredClone(entry.after);
    const feature = partialAfter.features[0]!;
    const partialFeature = {
      ...feature,
      scenarios: [
        ...feature.scenarios,
        {
          id: 'unknown-membership',
          line: 49,
          name: 'same order',
          references: [{ kind: 'issue' as const, identifier: 'acme/shop#41' }],
        },
      ],
    };
    const result = detectGherkinBackgroundInheritanceLoss({
      before: entry.before,
      after: { ...partialAfter, complete: false, features: [partialFeature] },
      correspondenceComplete: true,
      linkedTargets: entry.linkedTargets,
    });
    expect(result).toMatchObject({
      status: 'inconclusive',
      losses: [],
      reason: 'incomplete_parse',
    });
    expect(entry.indeterminate).toEqual([
      {
        scenarioId: 'unknown-membership',
        reason: 'after scenario lacks parser-supplied Rule membership',
      },
    ]);
    expect(score(entry.expected, observe(entry).labels)).toMatchObject({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 2,
    });
  });

  it('changes attribution scores when an affected descendant is dropped or its sibling is credited', () => {
    const entry = corpus.cases[0]!;
    // Score hand-labeled candidate rows to prove scenario attribution changes
    // the metric even when the report count stays fixed.
    const actual = structuredClone(entry.expected);
    const dropped = actual.filter((label) => label.scenarioId !== 'beta-order-b');
    expect(dropped).toHaveLength(actual.length - 1);
    expect(score(entry.expected, dropped)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
      precision: 1,
      recall: 0.5,
    });

    const creditedSibling = actual.map((label) =>
      label.scenarioId === 'beta-order-b'
        ? {
            ...label,
            scenarioId: 'gamma-restored',
            afterLine: 47,
            targets: [{ kind: 'issue' as const, identifier: 'acme/shop#41' }],
          }
        : label,
    );
    expect(creditedSibling).toHaveLength(actual.length);
    expect(score(entry.expected, creditedSibling)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
