import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { projectLicenseControlCoverage } from '../src/license-control-coverage.js';
import { mapLicensePolicyControls } from '../src/license-policy-controls.js';
import { reconcileScanCodeLicenseInventory } from '../src/scancode-license-inventory.js';
import type { LicensePolicyOutcome } from '../src/license-policy-controls.js';
import type {
  PolicyControlMappingTable,
  PolicyMappingRevisions,
} from '../src/policy-control-mapping.js';

interface ExpectedPackage {
  packageName: string;
  packageVersion: string;
  policyCoverage: 'observed' | 'missing';
  observations: { ruleId: string; outcome: string; occurrenceCount: number }[];
}
interface CorpusCase {
  id: string;
  scanSnapshotIdentity: string;
  policySnapshotIdentity: string;
  scan: Parameters<typeof reconcileScanCodeLicenseInventory>[0];
  outcomes: LicensePolicyOutcome[];
  expected: ExpectedPackage[];
  expectedSummary: {
    reviewedPackageCount: number;
    packagesMissingPolicyObservations: number;
    unmatchedPolicyOutcomeCount: number;
    duplicatePolicyObservationCount: number;
  };
  expectedUnmatched: {
    packageName: string;
    packageVersion: string;
    ruleId: string;
    outcome: string;
    occurrenceCount: number;
  }[];
}
interface Corpus {
  id: string;
  revisions: PolicyMappingRevisions;
  mappings: PolicyControlMappingTable;
  provenance: Parameters<typeof mapLicensePolicyControls>[2];
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/license-observation-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;

function project(item: CorpusCase) {
  const inventory = reconcileScanCodeLicenseInventory({
    ...item.scan,
    provenance: { origin: 'executed', tool: 'synthetic-scancode', version: '1.0.0' },
  });
  const policy = mapLicensePolicyControls(
    corpus.revisions,
    corpus.mappings,
    corpus.provenance,
    item.outcomes,
  );
  return projectLicenseControlCoverage({
    scanSnapshotIdentity: item.scanSnapshotIdentity,
    policySnapshotIdentity: item.policySnapshotIdentity,
    inventory,
    policy,
  });
}

function labels(result: ReturnType<typeof projectLicenseControlCoverage>): ExpectedPackage[] {
  return result.packages.map((pkg) => ({
    packageName: pkg.name,
    packageVersion: pkg.version,
    policyCoverage: pkg.policyCoverage,
    observations: pkg.policyObservations.map(({ ruleId, outcome, occurrenceCount }) => ({
      ruleId,
      outcome,
      occurrenceCount,
    })),
  }));
}

function sameLabel(left: ExpectedPackage, right: ExpectedPackage): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function score(actual: readonly ExpectedPackage[], expected: readonly ExpectedPackage[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.findIndex((candidate) => sameLabel(candidate, label));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length === 0 ? 1 : truePositives / actual.length,
    recall: expected.length === 0 ? 1 : truePositives / expected.length,
  };
}

describe('PolicyAudit license observation corpus v1', () => {
  it('requires stable unique case IDs and scores package plus exact-version labels once', () => {
    expect(corpus.id).toBe('license-observation-corpus-v1');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'partial-version-coverage',
      'fully-covered-repair',
    ]);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const allActual: ExpectedPackage[] = [];
    const allExpected: ExpectedPackage[] = [];
    for (const item of corpus.cases) {
      const result = project(item);
      const actual = labels(result);
      expect(actual, item.id).toEqual(item.expected);
      expect(result.summary, `${item.id}: separate summary counts`).toEqual(item.expectedSummary);
      expect(
        result.unmatchedPolicyOutcomes.map(
          ({ packageName, packageVersion, ruleId, outcome, occurrenceCount }) => ({
            packageName,
            packageVersion,
            ruleId,
            outcome,
            occurrenceCount,
          }),
        ),
      ).toEqual(item.expectedUnmatched);
      allActual.push(...actual);
      allExpected.push(...item.expected);
    }
    expect(score(allActual, allExpected)).toEqual({
      truePositives: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps a missing version distinct while another version is observed, and distinguishes duplicates and unmatched outcomes', () => {
    const item = corpus.cases[0]!;
    const result = project(item);
    expect(
      result.packages.find(({ name, version }) => name === 'willow-io' && version === '1.0.0'),
    ).toMatchObject({ policyCoverage: 'missing', policyObservations: [] });
    expect(
      result.packages.find(({ name, version }) => name === 'willow-io' && version === '2.0.0'),
    ).toMatchObject({ policyCoverage: 'observed', policyObservations: [{ occurrenceCount: 2 }] });
    expect(result.summary.duplicatePolicyObservationCount).toBe(1);
    expect(result.summary.unmatchedPolicyOutcomeCount).toBe(1);
    expect(result.packages.find(({ name }) => name === 'cedar-parser')).toMatchObject({
      policyCoverage: 'missing',
    });
    expect(JSON.stringify(result)).not.toMatch(/violation|compliant|approved|legal conclusion/i);
  });

  it('rejects mismatched snapshots before returning a projection', () => {
    const item = corpus.cases[0]!;
    const inventory = reconcileScanCodeLicenseInventory({
      ...item.scan,
      provenance: { origin: 'executed', tool: 'synthetic-scancode', version: '1.0.0' },
    });
    const policy = mapLicensePolicyControls(
      corpus.revisions,
      corpus.mappings,
      corpus.provenance,
      item.outcomes,
    );
    expect(() =>
      projectLicenseControlCoverage({
        scanSnapshotIdentity: item.scanSnapshotIdentity,
        policySnapshotIdentity: `${item.policySnapshotIdentity}-different`,
        inventory,
        policy,
      }),
    ).toThrow('invalid license control coverage input');
  });

  it('scores a changed expected label as one miss and one extra', () => {
    const item = corpus.cases[1]!;
    const actual = labels(project(item));
    const changed = item.expected.map((label, index) =>
      index === 0 ? { ...label, packageVersion: '3.1.1' } : label,
    );
    expect(score(actual, changed)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
