import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reconcileScanCodeLicenseInventory } from '../src/scancode-license-inventory.js';

interface Label {
  name: string;
  version: string;
  status: 'normalized' | 'unknown' | 'unsupported' | 'conflict' | 'missing';
  normalized: string | null;
  tree: unknown;
}

interface CorpusCase {
  id: string;
  reviewedPackages: { name: string; version: string }[];
  scanRows: { name: string; version: string; detectedLicenseExpression: string }[];
  labels: Label[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/scancode-inventory-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

const knownLicenses = ['MIT', 'Apache-2.0', 'GPL-2.0-only'];
const knownExceptions = ['Classpath-exception-2.0'];
const provenance = { origin: 'executed' as const, tool: 'fictional-scancode', version: '1.0' };
const key = (value: { name: string; version: string }) =>
  `${value.name.length}:${value.name}${value.version}`;

function evaluate(labelsByCase: CorpusCase[]) {
  const expectedIds = [
    'two-reviewed-versions-and-compound-expression',
    'conflict-missing-coverage-and-extra-row',
    'unknown-exception',
    'corrected-report-reordered',
  ];
  expect(labelsByCase.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
  expect(new Set(labelsByCase.map(({ id }) => id)).size).toBe(expectedIds.length);

  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  const unavailable = { unknown: 0, unsupported: 0, conflict: 0, missing: 0 };
  const actualByCase = new Map<string, ReturnType<typeof reconcileScanCodeLicenseInventory>>();

  for (const example of labelsByCase) {
    const identities = example.labels.map(key);
    expect(new Set(identities).size, `${example.id}: unique labels`).toBe(identities.length);
    expect(identities.sort(), `${example.id}: exact reviewed package coverage`).toEqual(
      example.reviewedPackages.map(key).sort(),
    );
    const result = reconcileScanCodeLicenseInventory({
      reviewedPackages: example.reviewedPackages,
      scanRows: example.scanRows,
      knownLicenses,
      knownExceptions,
      provenance,
    });
    actualByCase.set(example.id, result);
    const actualKeys = result.packages.map(key);
    expect(actualKeys, `${example.id}: result package coverage`).toEqual(
      example.reviewedPackages.map(key),
    );

    const labels = new Map(example.labels.map((label) => [key(label), label]));
    const actualAvailable = result.packages.filter((pkg) => pkg.status === 'normalized');
    const expectedAvailable = example.labels.filter((label) => label.status === 'normalized');
    const remainingExpected = [...expectedAvailable];
    for (const pkg of actualAvailable) {
      const index = remainingExpected.findIndex(
        (label) =>
          key(label) === key(pkg) &&
          label.normalized === pkg.normalized &&
          JSON.stringify(label.tree) === JSON.stringify(pkg.tree),
      );
      if (index === -1) falsePositives++;
      else {
        truePositives++;
        remainingExpected.splice(index, 1);
      }
    }
    falseNegatives += remainingExpected.length;

    for (const pkg of result.packages) {
      const label = labels.get(key(pkg))!;
      expect(pkg.status, `${example.id}/${pkg.name}@${pkg.version}: status`).toBe(label.status);
      expect(
        pkg.normalized,
        `${example.id}/${pkg.name}@${pkg.version}: normalized expression`,
      ).toBe(label.normalized);
      expect(pkg.tree, `${example.id}/${pkg.name}@${pkg.version}: normalized tree`).toEqual(
        label.tree,
      );
      if (pkg.status !== 'normalized') unavailable[pkg.status]++;
    }
  }

  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    metrics: {
      truePositives,
      falsePositives,
      falseNegatives,
      precision: precisionDenominator ? truePositives / precisionDenominator : null,
      recall: recallDenominator ? truePositives / recallDenominator : null,
    },
    unavailable,
    actualByCase,
  };
}

describe('ScanCode inventory independently labeled corpus v1', () => {
  it('covers every case and matches normalized observations one to one', () => {
    expect(corpus.version).toBe(1);
    const report = evaluate(corpus.cases);
    expect(report.metrics).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(report.unavailable).toEqual({ unknown: 1, unsupported: 0, conflict: 1, missing: 2 });
    expect(
      report.actualByCase.get('conflict-missing-coverage-and-extra-row')?.summary,
    ).toMatchObject({
      unmatchedScanRowCount: 1,
      missingCount: 1,
      conflictCount: 1,
    });
  });

  it('keeps package attribution stable when scan row order changes', () => {
    const example = corpus.cases.find(({ id }) => id === 'corrected-report-reordered')!;
    const forward = reconcileScanCodeLicenseInventory({
      reviewedPackages: example.reviewedPackages,
      scanRows: example.scanRows,
      knownLicenses,
      knownExceptions,
      provenance,
    });
    const reversed = reconcileScanCodeLicenseInventory({
      reviewedPackages: example.reviewedPackages,
      scanRows: [...example.scanRows].reverse(),
      knownLicenses,
      knownExceptions,
      provenance,
    });
    expect(reversed.packages).toEqual(forward.packages);
    expect(reversed.summary).toEqual(forward.summary);
  });

  it('counts a wrong independent label as one extra and one miss', () => {
    const altered = structuredClone(corpus.cases);
    const example = altered.find(({ id }) => id === 'corrected-report-reordered')!;
    example.labels[0]!.normalized = 'MIT';
    expect(() => evaluate(altered)).toThrow(/normalized expression/);

    // Score independently before the label assertion: a wrong label cannot pass as a match.
    const label = example.labels[0]!;
    const result = reconcileScanCodeLicenseInventory({
      reviewedPackages: example.reviewedPackages,
      scanRows: example.scanRows,
      knownLicenses,
      knownExceptions,
      provenance,
    });
    const actual = result.packages.filter((pkg) => pkg.status === 'normalized');
    const expected = example.labels.filter((item) => item.status === 'normalized');
    const matched = actual.filter((pkg) =>
      expected.some(
        (item) =>
          key(item) === key(pkg) &&
          item.normalized === pkg.normalized &&
          JSON.stringify(item.tree) === JSON.stringify(pkg.tree),
      ),
    ).length;
    expect(label.normalized).toBe('MIT');
    expect({
      truePositives: matched,
      falsePositives: actual.length - matched,
      falseNegatives: expected.length - matched,
    }).toEqual({ truePositives: 0, falsePositives: 1, falseNegatives: 1 });
  });
});
