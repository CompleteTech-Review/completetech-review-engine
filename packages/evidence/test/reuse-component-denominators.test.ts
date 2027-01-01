import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  evaluateReuseComponentCoverage,
  type ReuseComponentCoverageResult,
  type ReuseComponentDiagnostic,
  type ReuseComponentInventoryEntry,
  type ReuseComponentSummary,
} from '../src/reuse-component-coverage.js';
import {
  evaluateReuseFileCoverage,
  type ReuseFileCoverageInput,
  type ReuseMetadataCategory,
} from '../src/reuse-file-coverage.js';

interface MissingMetadataLabel {
  readonly component: string;
  readonly path: string;
  readonly missing: ReuseMetadataCategory;
}

interface ScopedLabel extends MissingMetadataLabel {
  readonly caseId: string;
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly reuseCoverage: ReuseFileCoverageInput;
  readonly components: readonly ReuseComponentInventoryEntry[];
  readonly expectedSummary: ReuseComponentSummary;
  readonly expectedMissingMetadataLabels: readonly MissingMetadataLabel[];
  readonly expectedDiagnostics: readonly ReuseComponentDiagnostic[];
  readonly expectedComponentCounts: readonly {
    readonly component: string;
    readonly files: number;
  }[];
}

interface Corpus {
  readonly schemaVersion: string;
  readonly corpusId: string;
  readonly description: string;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/reuse-component-denominators-v1/corpus.json',
    import.meta.url,
  ),
);

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe('1.0.0');
  expect(corpus.corpusId).toBe('reuse-component-denominators-v1');
  expect(corpus.cases.length).toBe(2);
  expect(new Set(corpus.cases.map((entry) => entry.id)).size).toBe(corpus.cases.length);
  return corpus;
}

function replayCase(
  reuseCoverage: ReuseFileCoverageInput,
  components: readonly ReuseComponentInventoryEntry[],
): ReuseComponentCoverageResult {
  const fileCoverage = evaluateReuseFileCoverage(reuseCoverage);
  return evaluateReuseComponentCoverage({ coverage: fileCoverage, components });
}

/**
 * Extracts only supported missing-metadata claims from observed files inside
 * the REUSE inventory. Unobserved incomplete files, paths outside the REUSE
 * inventory, and covered files do not produce missing-metadata claims.
 */
function extractSupportedClaims(
  caseId: string,
  result: ReuseComponentCoverageResult,
): ScopedLabel[] {
  return result.files
    .filter((file) => file.inReuseInventory && file.observed && file.missing.length > 0)
    .flatMap((file) =>
      file.missing.map((missing) => ({
        caseId,
        component: file.component,
        path: file.path,
        missing,
      })),
    );
}

function sameLabel(left: ScopedLabel, right: ScopedLabel): boolean {
  return (
    left.caseId === right.caseId &&
    left.component === right.component &&
    left.path === right.path &&
    left.missing === right.missing
  );
}

function scoreClaims(actual: readonly ScopedLabel[], expected: readonly ScopedLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const claim of actual) {
    const index = remaining.findIndex((label) => sameLabel(label, claim));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives > 0 ? truePositives / (truePositives + falsePositives) : null,
    recall:
      truePositives + falseNegatives > 0 ? truePositives / (truePositives + falseNegatives) : null,
  };
}

describe('PolicyAudit REUSE component denominators corpus v1', () => {
  it('scores exact component and file missing-metadata claims separately from repository-wide counts', () => {
    const corpus = loadCorpus();
    const allActual: ScopedLabel[] = [];
    const allExpected: ScopedLabel[] = [];

    for (const item of corpus.cases) {
      const result = replayCase(item.reuseCoverage, item.components);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.complete).toBe(false);
      expect(result.summary).toEqual(item.expectedSummary);
      expect(result.components).toEqual(item.expectedComponentCounts);
      expect(result.diagnostics).toEqual(item.expectedDiagnostics);
      expect(result.diagnosticsTruncated).toBe(false);

      // Verify unobserved incomplete and outside-inventory entries never emit missing-metadata claims.
      const incomplete = result.files.filter((file) => file.status === 'unobserved_incomplete');
      expect(incomplete).toHaveLength(1);
      expect(incomplete[0]).toMatchObject({
        component: 'core',
        path: 'src/core/pending.ts',
        inReuseInventory: true,
        observed: false,
        missing: [],
      });
      const outside = result.files.filter((file) => file.status === 'outside_reuse_inventory');
      expect(outside).toHaveLength(1);
      expect(outside[0]).toMatchObject({
        component: 'core',
        path: 'src/generated/meta.ts',
        inReuseInventory: false,
        observed: false,
        missing: [],
      });

      const actual = extractSupportedClaims(item.id, result);
      const expected = item.expectedMissingMetadataLabels.map((label) => ({
        caseId: item.id,
        ...label,
      }));
      expect(scoreClaims(actual, expected)).toEqual({
        truePositives: expected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
      });

      allActual.push(...actual);
      allExpected.push(...expected);
    }

    const total = scoreClaims(allActual, allExpected);
    console.info(`reuse-component-denominators score: ${JSON.stringify(total)}`);
    expect(total).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps unique repository totals constant when a shared assignment moves between components', () => {
    const corpus = loadCorpus();
    const overlapping = corpus.cases.find((item) => item.id === 'overlapping-ownership')!;
    const reassigned = corpus.cases.find((item) => item.id === 'reassigned-shared-ownership')!;

    const first = replayCase(overlapping.reuseCoverage, overlapping.components);
    const second = replayCase(reassigned.reuseCoverage, reassigned.components);

    expect(second.summary).toEqual(first.summary);
    expect(first.summary.missingLicenseFiles).toBe(1);
    expect(first.summary.sharedFiles).toBe(1);

    // Component-level clean status shifts when the shared omission moves from cli to docs.
    const docsFirst = first.files.filter((file) => file.component === 'docs');
    expect(docsFirst.every((file) => file.status === 'covered')).toBe(true);
    const docsSecond = second.files.filter((file) => file.component === 'docs');
    expect(docsSecond.some((file) => file.status === 'missing_license')).toBe(true);

    // Exact component+file claims diverge even though unique repository counts match.
    const firstLabels = extractSupportedClaims('shared-check', first);
    const secondLabels = extractSupportedClaims('shared-check', second);
    expect(scoreClaims(secondLabels, firstLabels)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });

  it('replays deterministically when inventory, observations, components, and files are reordered', () => {
    const corpus = loadCorpus();
    for (const item of corpus.cases) {
      const baseline = replayCase(item.reuseCoverage, item.components);
      const reordered = replayCase(
        {
          ...item.reuseCoverage,
          inventory: [...item.reuseCoverage.inventory].reverse(),
          observations: [...item.reuseCoverage.observations].reverse(),
        },
        [...item.components]
          .reverse()
          .map((entry) => ({ component: entry.component, files: [...entry.files].reverse() })),
      );
      expect(reordered).toEqual(baseline);
    }
  });

  it('catches a deliberately wrong label and consumes expected labels only once', () => {
    const corpus = loadCorpus();
    const allActual: ScopedLabel[] = [];
    const allExpected: ScopedLabel[] = [];
    for (const item of corpus.cases) {
      allActual.push(
        ...extractSupportedClaims(item.id, replayCase(item.reuseCoverage, item.components)),
      );
      allExpected.push(
        ...item.expectedMissingMetadataLabels.map((label) => ({ caseId: item.id, ...label })),
      );
    }

    const corruptedExpected = allExpected.map((label, index) =>
      index === 0 ? { ...label, missing: 'license' as const } : label,
    );
    expect(scoreClaims(allActual, corruptedExpected)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });

    // Duplicating a supported claim must register as a false positive.
    expect(scoreClaims([...allActual, allActual[0]!], allExpected)).toEqual({
      truePositives: 6,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 6 / 7,
      recall: 1,
    });
  });
});
