import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkCleanCodeReportCoverage,
  type CleanCodeCiDelivery,
  type CleanCodeCiExpectation,
} from '../src/clean-code-report-coverage.js';

interface Observation {
  toolName: string;
  ruleId: string;
}
interface Delivery {
  artifactId: string;
  toolName: string;
  toolVersion: string;
  head?: 'current' | 'stale';
  results: { ruleId: string; message: string }[];
}
interface CorpusCase {
  id: string;
  expectations: CleanCodeCiExpectation[];
  deliveries: Delivery[];
  coverage: {
    complete: boolean;
    expectedCount: number;
    admittedCount: number;
    issues: string[];
    missingArtifactIds: string[];
  };
  expectedObservations: Observation[];
}
interface Corpus {
  schemaVersion: number;
  corpusId: string;
  cases: CorpusCase[];
}

const scope = { installationId: 41, repositoryId: 73, headSha: 'a'.repeat(40) };
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/clean-report-inventory-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'mixed-incomplete-replayed-unexpected-and-stale',
  'repaired-mixed-tool-delivery-set',
  'complete-valid-empty-report',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly Observation[], expected: readonly Observation[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(observation));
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
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function report(delivery: Delivery, toolVersion: string): CleanCodeCiDelivery {
  return {
    artifactId: delivery.artifactId,
    report: {
      ...scope,
      headSha: delivery.head === 'stale' ? 'b'.repeat(40) : scope.headSha,
      provenance: { toolName: delivery.toolName, toolVersion, tier: 1 },
      content: Buffer.from(
        JSON.stringify({
          version: '2.1.0',
          runs: [
            {
              tool: { driver: { name: delivery.toolName, version: toolVersion } },
              results: delivery.results.map(({ ruleId, message }) => ({
                ruleId,
                message: { text: message },
                level: 'warning',
                locations: [
                  {
                    physicalLocation: {
                      artifactLocation: { uri: 'src/changed.rs' },
                      region: { startLine: 12 },
                    },
                  },
                ],
              })),
            },
          ],
        }),
      ),
    },
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('clean-report-inventory-corpus-v1');
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('CleanCode report inventory corpus v1', () => {
  it('checks completeness and issue details independently from labeled observations', () => {
    const corpus = loadCorpus();
    let totals = { truePositives: 0, falsePositives: 0, falseNegatives: 0 };
    let scoredObservations = 0;

    for (const item of corpus.cases) {
      const deliveries = item.deliveries.map((entry) => {
        const expected = item.expectations.find(
          ({ artifactId }) => artifactId === entry.artifactId,
        );
        return report(entry, expected?.toolVersion ?? entry.toolVersion);
      });
      const result = checkCleanCodeReportCoverage({
        scope,
        expectations: item.expectations,
        deliveries,
      });
      expect(result.complete, `${item.id}: complete`).toBe(item.coverage.complete);
      expect(result.expectedCount, `${item.id}: expected count`).toBe(item.coverage.expectedCount);
      expect(result.admittedCount, `${item.id}: admitted count`).toBe(item.coverage.admittedCount);
      expect(result.issues.map(({ code }) => code).sort(), `${item.id}: issues`).toEqual(
        [...item.coverage.issues].sort(),
      );
      expect([...result.missingArtifactIds].sort(), `${item.id}: missing artifacts`).toEqual(
        [...item.coverage.missingArtifactIds].sort(),
      );

      const actual = result.reports.flatMap(({ tool, results }) =>
        results.map(({ ruleId }) => ({ toolName: tool.name, ruleId })),
      );
      expect(actual.length, `${item.id}: admitted observation count`).toBe(
        item.expectedObservations.length,
      );
      const measured = score(actual, item.expectedObservations);
      expect(measured.falsePositives, `${item.id}: false positives`).toBe(0);
      expect(measured.falseNegatives, `${item.id}: false negatives`).toBe(0);
      totals = {
        truePositives: totals.truePositives + measured.truePositives,
        falsePositives: totals.falsePositives + measured.falsePositives,
        falseNegatives: totals.falseNegatives + measured.falseNegatives,
      };
      scoredObservations += actual.length;
    }

    const precision = totals.truePositives / (totals.truePositives + totals.falsePositives);
    const recall = totals.truePositives / (totals.truePositives + totals.falseNegatives);
    console.info('CleanCode inventory corpus observation scores', {
      ...totals,
      precision,
      recall,
      scoredObservations,
    });
    expect(totals).toEqual({ truePositives: 4, falsePositives: 0, falseNegatives: 0 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('detects tool or rule label drift with one-to-one matching', () => {
    const repaired = loadCorpus().cases.find(
      ({ id }) => id === 'repaired-mixed-tool-delivery-set',
    )!;
    const changed = repaired.expectedObservations.map((observation, index) =>
      index === 0 ? { ...observation, ruleId: 'CL999' } : observation,
    );
    const measured = score(repaired.expectedObservations, changed);
    expect(measured).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
