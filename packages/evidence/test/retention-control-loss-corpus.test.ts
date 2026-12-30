import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assessRetentionPathCoverage } from '../src/retention-path-coverage.js';
import { compareRetentionPathRegressions } from '../src/retention-path-regressions.js';

type Control = 'retentionDeclaration' | 'deletionPath';
interface SnapshotControls {
  readonly declarations: readonly string[];
  readonly paths: readonly string[];
}
interface AssetCase {
  readonly asset: string;
  readonly baseSource: { readonly path: string; readonly line: number };
  readonly headSource: { readonly path: string; readonly line: number };
  readonly base: SnapshotControls;
  readonly head: SnapshotControls;
  readonly expected: {
    readonly lost: readonly Control[];
    readonly indeterminate: readonly Control[];
  };
}
interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly inventoryComplete: { readonly base: boolean; readonly head: boolean };
  readonly assets: readonly AssetCase[];
}
interface Corpus {
  readonly version: string;
  readonly target: string;
  readonly validatorVersion: string;
  readonly dataRecordsRequired: boolean;
  readonly cases: readonly CorpusCase[];
}
interface Score {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const repository = 'synthetic/data-governance';
const baseRevision = 'base-v1';
const headRevision = 'head-v1';
const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/retention-control-loss-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'surviving-asset-loses-deletion-only',
  'second-asset-loses-both-controls',
  'preexisting-uncovered-and-restored-path',
  'incomplete-inventory-is-unavailable-evidence',
];

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe('1.0.0');
  expect(corpus.target).toBe('assessRetentionPathCoverage+compareRetentionPathRegressions');
  expect(corpus.validatorVersion).toBe('1.0.0');
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

const observationKey = (asset: string, control: Control) => JSON.stringify([asset, control]);

function score(actual: readonly string[], expected: readonly string[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function project(item: CorpusCase, revision: string, side: 'base' | 'head') {
  const inventory = item.assets.map((asset) => ({
    repository,
    revision,
    asset: asset.asset,
    source: side === 'base' ? asset.baseSource : asset.headSource,
  }));
  const retentionDeclarations = item.assets.flatMap((asset) =>
    (side === 'base' ? asset.base : asset.head).declarations.map((declarationId) => ({
      repository,
      revision,
      asset: asset.asset,
      declarationId,
    })),
  );
  const deletionPaths = item.assets.flatMap((asset) =>
    (side === 'base' ? asset.base : asset.head).paths.map((pathId) => ({
      repository,
      revision,
      asset: asset.asset,
      pathId,
    })),
  );
  const coverage = assessRetentionPathCoverage({
    inventory,
    retentionDeclarations,
    deletionPaths,
    inventoryComplete: item.inventoryComplete[side],
  });
  return {
    repository,
    revision,
    inventoryComplete: item.inventoryComplete[side],
    results: coverage.results,
  };
}

describe('DataSteward retention control loss corpus v1', () => {
  it('replays paired inventories and scores verified loss separately from unavailable evidence', () => {
    const corpus = loadCorpus();
    expect(corpus.dataRecordsRequired).toBe(false);
    const actualLosses: string[] = [];
    const expectedLosses: string[] = [];
    const actualUnavailable: string[] = [];
    const expectedUnavailable: string[] = [];
    let cleanControls = 0;

    for (const item of corpus.cases) {
      const base = project(item, baseRevision, 'base');
      const head = project(item, headRevision, 'head');
      const output = compareRetentionPathRegressions({
        baseRepository: repository,
        baseRevision,
        headRepository: repository,
        headRevision,
        base,
        head,
      });
      const actualCaseLosses = output.regressions.flatMap((regression) =>
        regression.lost.map((control) => observationKey(regression.asset, control)),
      );
      const actualCaseUnavailable = output.regressions.flatMap((regression) =>
        regression.indeterminate.map((control) => observationKey(regression.asset, control)),
      );
      const expectedCaseLosses = item.assets.flatMap((asset) =>
        asset.expected.lost.map((control) => observationKey(asset.asset, control)),
      );
      const expectedCaseUnavailable = item.assets.flatMap((asset) =>
        asset.expected.indeterminate.map((control) => observationKey(asset.asset, control)),
      );
      const lossScore = score(actualCaseLosses, expectedCaseLosses);
      const unavailableScore = score(actualCaseUnavailable, expectedCaseUnavailable);
      expect(lossScore.falsePositives, `${item.id}: unexpected verified losses`).toBe(0);
      expect(lossScore.misses, `${item.id}: missed verified losses`).toBe(0);
      expect(unavailableScore.falsePositives, `${item.id}: unexpected unavailable evidence`).toBe(
        0,
      );
      expect(unavailableScore.misses, `${item.id}: missed unavailable evidence`).toBe(0);
      actualLosses.push(...actualCaseLosses);
      expectedLosses.push(...expectedCaseLosses);
      actualUnavailable.push(...actualCaseUnavailable);
      expectedUnavailable.push(...expectedCaseUnavailable);
      cleanControls += item.assets.reduce(
        (count, asset) =>
          count + 2 - asset.expected.lost.length - asset.expected.indeterminate.length,
        0,
      );
    }

    const lossScore = score(actualLosses, expectedLosses);
    const unavailableScore = score(actualUnavailable, expectedUnavailable);
    expect(lossScore).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
    expect(unavailableScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
    expect(cleanControls).toBe(5);
    console.info('retention-control-loss-corpus-v1 scores', {
      verifiedLosses: lossScore,
      unavailableEvidence: unavailableScore,
      cleanControls,
    });
  });

  it('makes a perturbed expected control produce one miss and one extra observation', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'surviving-asset-loses-deletion-only')!;
    const base = project(item, baseRevision, 'base');
    const head = project(item, headRevision, 'head');
    const output = compareRetentionPathRegressions({
      baseRepository: repository,
      baseRevision,
      headRepository: repository,
      headRevision,
      base,
      head,
    });
    const observed = output.regressions.flatMap((regression) =>
      regression.lost.map((control) => observationKey(regression.asset, control)),
    );
    const perturbedExpected = [observationKey('warehouse.customer', 'retentionDeclaration')];
    expect(score(observed, perturbedExpected)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
  });
});
