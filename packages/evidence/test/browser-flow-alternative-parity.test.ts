import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkBrowserCompoundFeatureSupport,
  BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION,
  type BrowserCompoundOperation,
} from '../src/browser-compound-feature-support.js';
import {
  assessBrowserTargetIntersection,
  BROWSER_TARGET_INTERSECTION_VERSION,
  type BrowserTargetIntersectionFlow,
  type BrowserTargetIntersectionResult,
} from '../src/browser-target-intersection.js';
import {
  BROWSER_SUPPORT_CHECK_VERSION,
  type BrowserSupportDiagnostic,
  type BrowserSupportInput,
  type BrowserTarget,
  type FeatureUsage,
} from '../src/browser-support-check.js';

type ExpectedNoFallback = {
  target: BrowserTarget;
  status: 'supported' | 'incompatible';
  blockingFeatures: string[];
};

type ExpectedAlternative = {
  target: BrowserTarget;
  status: 'supported' | 'incompatible';
  blockingUsageIndices: number[];
  blockingFeatures: string[];
};

type ExpectedUnresolved = {
  target: BrowserTarget;
  status: 'unresolved';
  blockingUsageIndices: number[];
  missingFeatures: string[];
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  intersectionVersion: string;
  compoundVersion: string;
  scope: string;
  targets: BrowserTarget[];
  noFallbackFlow: {
    id: string;
    requirements: FeatureUsage[];
    table: NonNullable<BrowserSupportInput['table']>;
    expected: ExpectedNoFallback[];
  };
  alternativeFlow: {
    id: string;
    usages: BrowserTargetIntersectionFlow['usages'];
    table: NonNullable<BrowserSupportInput['table']>;
    expected: ExpectedAlternative[];
    expectedUnresolved: ExpectedUnresolved[];
    expectedSupportedUnionTargets: BrowserTarget[];
  };
};

type DeterminateLabel = {
  flowId: string;
  target: BrowserTarget;
  status: 'supported' | 'incompatible';
  blockingFeatures: string[];
};

type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/browser-flow-alternative-parity-v1/corpus.json',
    import.meta.url,
  ),
);

function targetKey(target: BrowserTarget | null): string {
  return target ? `${target.browser}@${target.version}` : 'null';
}

function labelIdentity(label: DeterminateLabel): string {
  return JSON.stringify([
    label.flowId,
    label.target.browser,
    label.target.version,
    label.status,
    [...label.blockingFeatures].sort(),
  ]);
}

function scoreOneToOne(
  expected: readonly DeterminateLabel[],
  actual: readonly DeterminateLabel[],
): Score {
  const remaining = expected.map(labelIdentity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(labelIdentity(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('browser-flow-alternative-parity-v1');
  expect(corpus.intersectionVersion).toBe(BROWSER_TARGET_INTERSECTION_VERSION);
  expect(corpus.compoundVersion).toBe(BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION);
  expect(corpus.scope).toMatch(/synthetic/i);
  expect(corpus.scope).toMatch(/no network/i);
  return corpus;
}

/** Independently enumerate every complete path combination across usages. */
function enumeratePathCombinations(
  flowId: string,
  usages: BrowserTargetIntersectionFlow['usages'],
): BrowserCompoundOperation[] {
  const perUsageOptions: FeatureUsage[][][] = usages.map((usage) => [
    [{ feature: usage.feature, source: usage.source }],
    ...usage.fallbackPaths.map((path) => [...path.requirements]),
  ]);

  let combos: FeatureUsage[][] = [[]];
  for (const options of perUsageOptions) {
    const next: FeatureUsage[][] = [];
    for (const prefix of combos) {
      for (const option of options) {
        next.push([...prefix, ...option]);
      }
    }
    combos = next;
  }

  return combos.map((requirements, index) => ({
    id: `${flowId}.combo-${index}`,
    requirements,
  }));
}

function blockingFeaturesFromIntersection(result: BrowserTargetIntersectionResult): string[] {
  const features = new Set<string>();
  for (const usage of result.blockingUsages) {
    for (const diagnostic of usage.primary) {
      if (diagnostic.status !== 'supported') features.add(diagnostic.feature);
    }
    for (const path of usage.fallbackPaths) {
      for (const diagnostic of path.diagnostics) {
        if (diagnostic.status !== 'supported') features.add(diagnostic.feature);
      }
    }
  }
  return [...features];
}

function toNoFallbackDeterminateLabels(
  flowId: string,
  results: readonly BrowserTargetIntersectionResult[],
): DeterminateLabel[] {
  return results
    .filter(
      (
        result,
      ): result is BrowserTargetIntersectionResult & {
        target: BrowserTarget;
        status: 'supported' | 'incompatible';
      } => result.target !== null && result.status !== 'unresolved',
    )
    .map((result) => ({
      flowId,
      target: result.target,
      status: result.status,
      blockingFeatures: blockingFeaturesFromIntersection(result),
    }));
}

describe('browser flow alternative parity v1', () => {
  it('agrees on determinate supported and incompatible targets with no fallbacks', () => {
    const corpus = loadCorpus();
    const { id, requirements, table, expected } = corpus.noFallbackFlow;

    // Ensure fixture table is complete and unflagged for every requirement/target pair.
    expect(table.entries).toHaveLength(requirements.length * corpus.targets.length);
    for (const entry of table.entries) {
      expect(entry.flags ?? []).toEqual([]);
    }

    const compound = checkBrowserCompoundFeatureSupport({
      operations: [{ id, requirements }],
      targets: corpus.targets,
      table,
    });
    const intersection = assessBrowserTargetIntersection({
      flows: [
        {
          id,
          usages: requirements.map((req) => ({ ...req, fallbackPaths: [] })),
        },
      ],
      targets: corpus.targets,
      table,
    });

    expect(compound.provenance).toEqual({
      validatorVersion: BROWSER_COMPOUND_FEATURE_SUPPORT_VERSION,
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision: table.revision ?? null,
      evidenceLevel: 'static_tool',
    });
    expect(intersection.provenance).toEqual({
      validatorVersion: BROWSER_TARGET_INTERSECTION_VERSION,
      fallbackCheckVersion: '1.0.0',
      checkVersion: BROWSER_SUPPORT_CHECK_VERSION,
      tableRevision: table.revision ?? null,
      tableRevisionMatches: true,
      evidenceLevel: 'static_tool',
    });

    const compoundResults = compound.operations[0]!.targets;
    expect(compoundResults).toHaveLength(corpus.targets.length);
    expect(intersection.results).toHaveLength(corpus.targets.length);

    const compoundLabels: DeterminateLabel[] = compoundResults.map((item) => {
      expect(item.target).not.toBeNull();
      expect(item.status).not.toBe('unknown');
      return {
        flowId: id,
        target: item.target!,
        status: item.status as 'supported' | 'incompatible',
        blockingFeatures: item.blockingPrerequisites.map((p) => p.feature),
      };
    });

    const intersectionLabels = toNoFallbackDeterminateLabels(id, intersection.results);
    expect(intersectionLabels).toHaveLength(expected.length);

    const expectedLabels: DeterminateLabel[] = expected.map((item) => ({
      flowId: id,
      target: item.target,
      status: item.status,
      blockingFeatures: item.blockingFeatures,
    }));

    expect(compoundLabels).toEqual(intersectionLabels);
    expect(scoreOneToOne(expectedLabels, compoundLabels)).toEqual({
      truePositives: expectedLabels.length,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(scoreOneToOne(expectedLabels, intersectionLabels)).toEqual({
      truePositives: expectedLabels.length,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('matches union of independently enumerated path combinations with flow projection', () => {
    const corpus = loadCorpus();
    const { id, usages, table, expected, expectedUnresolved, expectedSupportedUnionTargets } =
      corpus.alternativeFlow;

    const combinations = enumeratePathCombinations(id, usages);
    expect(combinations).toHaveLength(4);

    const comboAssessment = checkBrowserCompoundFeatureSupport({
      operations: combinations,
      targets: corpus.targets,
      table,
    });
    const unionSupported = new Set<string>();
    for (const operation of comboAssessment.operations) {
      for (const targetResult of operation.targets) {
        if (targetResult.status === 'supported' && targetResult.target) {
          unionSupported.add(targetKey(targetResult.target));
        }
      }
    }

    const projection = assessBrowserTargetIntersection({
      flows: [{ id, usages }],
      targets: corpus.targets,
      table,
    });
    const projectedSupported = new Set<string>(
      projection.results
        .filter((result) => result.status === 'supported' && result.target)
        .map((result) => targetKey(result.target)),
    );

    const expectedSupportedSet = new Set(expectedSupportedUnionTargets.map(targetKey));
    expect(unionSupported).toEqual(expectedSupportedSet);
    expect(projectedSupported).toEqual(unionSupported);

    // Paths that work only across different versions never combine to pass a target.
    const northstarResults = projection.results.filter(
      (result) => result.target?.browser === 'northstar',
    );
    expect(northstarResults.map((r) => [r.target?.version, r.status])).toEqual([
      ['1', 'incompatible'],
      ['2', 'incompatible'],
    ]);
    for (const result of northstarResults) {
      expect(result.blockingUsages.map((b) => b.usageIndex)).toEqual([0]);
    }

    // Missing entry on southstar@1 leaves support unresolved while preserving missing feature identity.
    const unresolvedResults = projection.results.filter((result) => result.status === 'unresolved');
    expect(unresolvedResults).toHaveLength(expectedUnresolved.length);
    for (let i = 0; i < expectedUnresolved.length; i++) {
      const actual = unresolvedResults[i]!;
      const exp = expectedUnresolved[i]!;
      expect(actual.target).toEqual(exp.target);
      expect(actual.blockingUsages.map((b) => b.usageIndex)).toEqual(exp.blockingUsageIndices);
      const missingFeatures = actual.blockingUsages
        .flatMap((usage) => [
          ...usage.primary,
          ...usage.fallbackPaths.flatMap((path) => path.diagnostics),
        ])
        .filter((diagnostic: BrowserSupportDiagnostic) => diagnostic.reason === 'missing-entry')
        .map((diagnostic) => diagnostic.feature);
      expect(missingFeatures).toEqual(exp.missingFeatures);
    }

    const actualDeterminate = toNoFallbackDeterminateLabels(id, projection.results);
    const expectedDeterminate: DeterminateLabel[] = expected.map((item) => ({
      flowId: id,
      target: item.target,
      status: item.status,
      blockingFeatures: item.blockingFeatures,
    }));

    expect(scoreOneToOne(expectedDeterminate, actualDeterminate)).toEqual({
      truePositives: expectedDeterminate.length,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('detects a deliberately wrong label in the local scorer', () => {
    const corpus = loadCorpus();
    const { id, usages, table, expected } = corpus.alternativeFlow;

    const projection = assessBrowserTargetIntersection({
      flows: [{ id, usages }],
      targets: corpus.targets,
      table,
    });
    const actualDeterminate = toNoFallbackDeterminateLabels(id, projection.results);
    const expectedDeterminate: DeterminateLabel[] = expected.map((item) => ({
      flowId: id,
      target: item.target,
      status: item.status,
      blockingFeatures: item.blockingFeatures,
    }));

    const corrupted = expectedDeterminate.map((label, index) =>
      index === 0
        ? {
            ...label,
            target: { browser: label.target.browser, version: '999' },
          }
        : label,
    );

    const score = scoreOneToOne(corrupted, actualDeterminate);
    expect(score.truePositives).toBe(expectedDeterminate.length - 1);
    expect(score.falsePositives).toBe(1);
    expect(score.falseNegatives).toBe(1);
    expect(score.precision).toBeLessThan(1);
    expect(score.recall).toBeLessThan(1);
  });
});
