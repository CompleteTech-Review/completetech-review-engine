import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyzeLicenseControlOutcomeConflicts } from '../src/license-control-outcome-conflicts.js';
import { projectLicenseControlCoverage } from '../src/license-control-coverage.js';
import { mapLicensePolicyControls } from '../src/license-policy-controls.js';
import { reconcileScanCodeLicenseInventory } from '../src/scancode-license-inventory.js';
import type { LicenseControlOutcomeConflictsResult } from '../src/license-control-outcome-conflicts.js';
import type { LicensePolicyOutcome } from '../src/license-policy-controls.js';
import type { ReviewedPackageEntry } from '../src/scancode-license-inventory.js';
import type { PolicyMappingRevisions } from '../src/policy-control-mapping.js';

type Case = {
  id: string;
  label: 'defect' | 'clean';
  reviewedPackages: ReviewedPackageEntry[];
  outcomes: LicensePolicyOutcome[];
  expected: LicenseControlOutcomeConflictsResult;
};
type Corpus = {
  version: number;
  revisions: PolicyMappingRevisions;
  policyProvenance: {
    origin: 'executed';
    tool: string;
    version: string;
    independentlyAttributed: true;
  };
  cases: Case[];
};
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/license-decision-conflicts-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
const mappingTable = {
  version: 'license-decision-conflicts-v1',
  entries: [
    { ...corpus.revisions, ruleId: 'license.allow', controlIds: ['LIC-1'] },
    { ...corpus.revisions, ruleId: 'license.notice', controlIds: ['LIC-2'] },
  ],
};

function analyze(item: Case): LicenseControlOutcomeConflictsResult {
  const policy = mapLicensePolicyControls(
    corpus.revisions,
    mappingTable,
    corpus.policyProvenance,
    item.outcomes,
  );
  const inventory = reconcileScanCodeLicenseInventory({
    reviewedPackages: item.reviewedPackages,
    scanRows: [],
    knownLicenses: [],
    knownExceptions: [],
    provenance: { origin: 'executed', tool: 'scancode-toolkit', version: '32.2.1' },
  });
  const coverage = projectLicenseControlCoverage({
    scanSnapshotIdentity: item.id,
    policySnapshotIdentity: item.id,
    inventory,
    policy,
  });
  return analyzeLicenseControlOutcomeConflicts(coverage, policy);
}

function conflictKey(value: LicenseControlOutcomeConflictsResult['conflicts'][number]): string {
  return JSON.stringify(value);
}
function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const value of actual) {
    const index = remaining.indexOf(value);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('license decision conflicts corpus v1', () => {
  it('checks the hand-labeled case inventory and complete internal-entry results', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'clean-consistent-repeats-and-unknown',
      'seeded-second-conflict-clean-neighbor',
      'seeded-version-isolated-conflict',
    ]);
    expect(
      corpus.cases
        .filter(({ label }) => label === 'defect')
        .map(({ id }) => id)
        .sort(),
    ).toEqual(['seeded-second-conflict-clean-neighbor', 'seeded-version-isolated-conflict']);
    expect(corpus.cases.filter(({ label }) => label === 'clean').map(({ id }) => id)).toEqual([
      'clean-consistent-repeats-and-unknown',
    ]);
    for (const item of corpus.cases) {
      expect(analyze(item), item.id).toEqual(item.expected);
    }
  });

  it('scores exact conflict records within each PR and responds to an extra and a dropped result', () => {
    const cleanScores = corpus.cases.map((item) => {
      const expected = item.expected.conflicts.map(conflictKey);
      const actual = analyze(item).conflicts.map(conflictKey);
      return { id: item.id, ...score(expected, actual) };
    });
    expect(cleanScores).toEqual([
      {
        id: 'seeded-version-isolated-conflict',
        truePositives: 1,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      },
      {
        id: 'clean-consistent-repeats-and-unknown',
        truePositives: 0,
        falsePositives: 0,
        misses: 0,
        precision: null,
        recall: null,
      },
      {
        id: 'seeded-second-conflict-clean-neighbor',
        truePositives: 1,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      },
    ]);
    const labeled = corpus.cases[0]!.expected.conflicts.map(conflictKey);
    const duplicate = [...labeled, labeled[0]!];
    expect(score(labeled, duplicate)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
    expect(score(labeled, [])).toEqual({
      truePositives: 0,
      falsePositives: 0,
      misses: 1,
      precision: null,
      recall: 0,
    });
  });
});
