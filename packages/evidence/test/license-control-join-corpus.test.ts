import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { projectLicenseControlCoverage } from '../src/license-control-coverage.js';
import { mapLicensePolicyControls } from '../src/license-policy-controls.js';
import { reconcileScanCodeLicenseInventory } from '../src/scancode-license-inventory.js';
import type { LicensePolicyOutcome } from '../src/license-policy-controls.js';

const fixtureDirectory = fileURLToPath(
  new URL('../../../fixtures/evaluation/license-control-join-corpus-v1/', import.meta.url),
);
const revisions = {
  policyBundle: 'synthetic-license-policy',
  policyBundleRevision: 'r1',
  standard: 'synthetic-license-standard',
  standardRevision: 'r1',
};
const mappings = {
  version: '1.0.0',
  entries: [{ ...revisions, ruleId: 'license.review', controlIds: ['LIC-1'] }],
};
const provenance = {
  origin: 'executed' as const,
  tool: 'synthetic-policy-runner',
  version: '1.0',
  independentlyAttributed: true,
};

interface PackageLabel {
  packageName: string;
  packageVersion: string;
}

interface CorpusCase {
  id: string;
  snapshotIdentity: string;
  inventory: {
    reviewedPackages: { name: string; version: string }[];
    scanRows: {
      name: string;
      version: string;
      detectedLicenseExpression: string;
    }[];
    knownLicenses: string[];
    knownExceptions: string[];
    provenance: { origin: 'executed'; tool: string; version: string };
  };
  policyOutcomes: LicensePolicyOutcome[];
  labels: {
    gaps: PackageLabel[];
    unscored: (PackageLabel & { reason: string })[];
  };
}

function readCase(name: string): CorpusCase {
  return JSON.parse(readFileSync(`${fixtureDirectory}${name}.json`, 'utf8')) as CorpusCase;
}

function evaluate(testCase: CorpusCase) {
  const inventory = reconcileScanCodeLicenseInventory(testCase.inventory);
  const policy = mapLicensePolicyControls(revisions, mappings, provenance, testCase.policyOutcomes);
  return projectLicenseControlCoverage({
    scanSnapshotIdentity: testCase.snapshotIdentity,
    policySnapshotIdentity: testCase.snapshotIdentity,
    inventory,
    policy,
  });
}

function key(value: PackageLabel): string {
  return JSON.stringify([value.packageName, value.packageVersion]);
}

function matchGaps(predicted: PackageLabel[], labeled: PackageLabel[]) {
  const remainingLabels = new Map<string, number>();
  for (const label of labeled)
    remainingLabels.set(key(label), (remainingLabels.get(key(label)) ?? 0) + 1);
  let truePositives = 0;
  for (const prediction of predicted) {
    const identity = key(prediction);
    const available = remainingLabels.get(identity) ?? 0;
    if (available > 0) {
      truePositives += 1;
      remainingLabels.set(identity, available - 1);
    }
  }
  const falsePositives = predicted.length - truePositives;
  const falseNegatives = [...remainingLabels.values()].reduce((total, count) => total + count, 0);
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: truePositives / (truePositives + falsePositives || 1),
    recall: truePositives / (truePositives + falseNegatives || 1),
  };
}

describe('license control join evaluation corpus', () => {
  const seeded = readCase('seeded');
  const corrected = readCase('corrected');
  const clean = readCase('clean');

  it('scores exact package-version gap labels once and keeps unscored mappings separate', () => {
    const cases = [seeded, corrected, clean];
    const allPredictions: PackageLabel[] = [];
    const allLabels: PackageLabel[] = [];
    let unscored = 0;

    for (const testCase of cases) {
      const result = evaluate(testCase);
      const predicted = result.packages
        .filter((pkg) => pkg.policyCoverage === 'missing')
        .map((pkg) => ({ packageName: pkg.name, packageVersion: pkg.version }));
      expect(predicted).toEqual(testCase.labels.gaps);
      for (const label of testCase.labels.unscored) {
        const pkg = result.packages.find(
          (entry) => entry.name === label.packageName && entry.version === label.packageVersion,
        );
        expect(pkg?.policyObservations).toContainEqual(
          expect.objectContaining({ status: 'unmapped', outcome: 'unmatched' }),
        );
        expect(predicted).not.toContainEqual({
          packageName: label.packageName,
          packageVersion: label.packageVersion,
        });
      }
      allPredictions.push(...predicted);
      allLabels.push(...testCase.labels.gaps);
      unscored += testCase.labels.unscored.length;
    }

    expect(matchGaps(allPredictions, allLabels)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(unscored).toBe(2);
  });

  it('retains scan, mapping, and outcome states for each exact package version', () => {
    const result = evaluate(seeded);
    expect(
      result.packages.map(({ name, version, scanStatus, policyCoverage }) => [
        name,
        version,
        scanStatus,
        policyCoverage,
      ]),
    ).toEqual([
      ['orbit-core', '1.0.0', 'normalized', 'observed'],
      ['orbit-core', '2.0.0', 'unknown', 'missing'],
      ['quartz-util', '4.2.0', 'normalized', 'observed'],
    ]);
    expect(result.packages[0]?.policyObservations).toMatchObject([
      { status: 'mapped', outcome: 'matched', controlIds: ['LIC-1'] },
    ]);
    expect(result.packages[1]?.licenseDiagnostics).toEqual([
      { code: 'unknown-license', identifier: 'Mystery-License' },
    ]);
    expect(result.packages[2]?.policyObservations).toMatchObject([
      { status: 'unmapped', outcome: 'unmatched', controlIds: [] },
    ]);
    expect(result.summary.packagesMissingPolicyObservations).toBe(1);
  });

  it('rejects stale snapshot joins and produces identical results after input permutation', () => {
    const result = evaluate(seeded);
    const inventory = reconcileScanCodeLicenseInventory(seeded.inventory);
    const policy = mapLicensePolicyControls(revisions, mappings, provenance, seeded.policyOutcomes);
    expect(() =>
      projectLicenseControlCoverage({
        scanSnapshotIdentity: seeded.snapshotIdentity,
        policySnapshotIdentity: 'sha256:stale',
        inventory,
        policy,
      }),
    ).toThrow('invalid license control coverage input');

    const permutedInventory = reconcileScanCodeLicenseInventory({
      ...seeded.inventory,
      reviewedPackages: [...seeded.inventory.reviewedPackages].reverse(),
      scanRows: [...seeded.inventory.scanRows].reverse(),
    });
    const permutedPolicy = mapLicensePolicyControls(
      revisions,
      mappings,
      provenance,
      [...seeded.policyOutcomes].reverse(),
    );
    expect(
      projectLicenseControlCoverage({
        scanSnapshotIdentity: seeded.snapshotIdentity,
        policySnapshotIdentity: seeded.snapshotIdentity,
        inventory: permutedInventory,
        policy: permutedPolicy,
      }),
    ).toEqual(result);
  });

  it('fails when an independently written package-version label is perturbed', () => {
    const result = evaluate(seeded);
    const predicted = result.packages
      .filter((pkg) => pkg.policyCoverage === 'missing')
      .map((pkg) => ({ packageName: pkg.name, packageVersion: pkg.version }));
    const perturbed = [{ ...seeded.labels.gaps[0]!, packageVersion: '9.9.9' }];
    expect(matchGaps(predicted, perturbed)).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });
  });
});
