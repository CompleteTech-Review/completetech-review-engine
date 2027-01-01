import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareLoopQueryPayloadBatches,
  type LoopQueryPayloadBatchDiagnostic,
  type LoopQueryPayloadBatchSnapshot,
} from '../src/loop-query-payload-batches.js';
import {
  assessLoopQueryPoolWaves,
  type LoopQueryPoolWavesResult,
} from '../src/loop-query-pool-waves.js';

interface PoolSpec {
  readonly poolIdentity: string;
  readonly capacity: number;
}

interface WaveGroupExpected {
  readonly groupIdentity: string;
  readonly before: {
    readonly minimumWaves: number;
    readonly largestPerSiteWaves: number;
    readonly contentionWaves: number;
  };
  readonly after: {
    readonly minimumWaves: number;
    readonly largestPerSiteWaves: number;
    readonly contentionWaves: number;
  };
  readonly contentionWavesIncreased: boolean;
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly itemSizesBytes: readonly number[] | null;
  readonly payload: {
    readonly before: LoopQueryPayloadBatchSnapshot;
    readonly after: LoopQueryPayloadBatchSnapshot;
  };
  readonly wave: {
    readonly groupIdentity: string;
    readonly targetSite: {
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly pool: PoolSpec | null;
    };
    readonly competitorSite: {
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly callCount: number | null;
      readonly pool: PoolSpec | null;
    };
  };
  readonly expected: {
    readonly payloadStatus: 'complete' | 'inconclusive';
    readonly payloadDiagnostics: readonly LoopQueryPayloadBatchDiagnostic[];
    readonly payloadCountIncreased: boolean | null;
    readonly waveStatus: 'complete' | 'inconclusive' | 'unavailable';
    readonly waveGroup: WaveGroupExpected | null;
    readonly minimumWavesIncreased: boolean | null;
  };
}

interface Corpus {
  readonly version: number;
  readonly cases: readonly CorpusCase[];
}

interface BinaryScores {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly trueNegatives: number;
  readonly precision: number;
  readonly recall: number;
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/query-batch-wave-composition-v1/corpus.json',
    import.meta.url,
  ),
);

const requiredIds = [
  'shared-pool-spare-capacity-absorbs-extra-request',
  'shared-pool-crosses-wave-boundary',
  'separate-pool-isolates-extra-request',
  'item-exceeds-empty-request',
  'inconclusive-unknown-item-sizes',
  'inconclusive-unknown-pool-membership',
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

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function scoreBinary(pairs: readonly { predicted: boolean; expected: boolean }[]): BinaryScores {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  let trueNegatives = 0;
  for (const { predicted, expected } of pairs) {
    if (predicted && expected) truePositives += 1;
    else if (predicted && !expected) falsePositives += 1;
    else if (!predicted && expected) falseNegatives += 1;
    else trueNegatives += 1;
  }
  const precision =
    truePositives + falsePositives === 0 ? 0 : truePositives / (truePositives + falsePositives);
  const recall =
    truePositives + falseNegatives === 0 ? 0 : truePositives / (truePositives + falseNegatives);
  return { truePositives, falsePositives, falseNegatives, trueNegatives, precision, recall };
}

function composeCase(item: CorpusCase): {
  readonly payloadResult: ReturnType<typeof compareLoopQueryPayloadBatches>;
  readonly waveResult: LoopQueryPoolWavesResult | null;
  readonly predictedPayloadCountIncreased: boolean | null;
  readonly predictedMinimumWavesIncreased: boolean | null;
} {
  const payloadResult = compareLoopQueryPayloadBatches({
    before: item.payload.before,
    after: item.payload.after,
    itemSizesBytes: item.itemSizesBytes,
  });
  expect(payloadResult.evidenceLevel).toBe('model_inferred');

  if (payloadResult.status === 'inconclusive') {
    return {
      payloadResult,
      waveResult: null,
      predictedPayloadCountIncreased: null,
      predictedMinimumWavesIncreased: null,
    };
  }

  const increase = payloadResult.diagnostics.find(
    (
      diagnostic,
    ): diagnostic is Extract<
      LoopQueryPayloadBatchDiagnostic,
      { code: 'payload-batch-requests-increased' }
    > =>
      diagnostic.code === 'payload-batch-requests-increased' &&
      diagnostic.functionIdentity === item.wave.targetSite.functionIdentity &&
      diagnostic.siteIdentity === item.wave.targetSite.siteIdentity,
  );
  if (!increase) {
    return {
      payloadResult,
      waveResult: null,
      predictedPayloadCountIncreased: false,
      predictedMinimumWavesIncreased: null,
    };
  }

  const groupSites = [
    {
      functionIdentity: item.wave.targetSite.functionIdentity,
      siteIdentity: item.wave.targetSite.siteIdentity,
    },
    {
      functionIdentity: item.wave.competitorSite.functionIdentity,
      siteIdentity: item.wave.competitorSite.siteIdentity,
    },
  ];
  const waveResult = assessLoopQueryPoolWaves({
    before: {
      complete: true,
      sites: [
        {
          functionIdentity: item.wave.targetSite.functionIdentity,
          siteIdentity: item.wave.targetSite.siteIdentity,
          callCount: increase.before.requests,
          pool: item.wave.targetSite.pool,
        },
        {
          functionIdentity: item.wave.competitorSite.functionIdentity,
          siteIdentity: item.wave.competitorSite.siteIdentity,
          callCount: item.wave.competitorSite.callCount,
          pool: item.wave.competitorSite.pool,
        },
      ],
      groups: [{ groupIdentity: item.wave.groupIdentity, sites: groupSites }],
    },
    after: {
      complete: true,
      sites: [
        {
          functionIdentity: item.wave.targetSite.functionIdentity,
          siteIdentity: item.wave.targetSite.siteIdentity,
          callCount: increase.after.requests,
          pool: item.wave.targetSite.pool,
        },
        {
          functionIdentity: item.wave.competitorSite.functionIdentity,
          siteIdentity: item.wave.competitorSite.siteIdentity,
          callCount: item.wave.competitorSite.callCount,
          pool: item.wave.competitorSite.pool,
        },
      ],
      groups: [{ groupIdentity: item.wave.groupIdentity, sites: groupSites }],
    },
  });
  expect(waveResult.evidenceLevel).toBe('model_inferred');

  if (waveResult.status === 'inconclusive') {
    return {
      payloadResult,
      waveResult,
      predictedPayloadCountIncreased: true,
      predictedMinimumWavesIncreased: null,
    };
  }

  const group = waveResult.groups.find(
    ({ groupIdentity }) => groupIdentity === item.wave.groupIdentity,
  );
  expect(group).toBeDefined();
  return {
    payloadResult,
    waveResult,
    predictedPayloadCountIncreased: true,
    predictedMinimumWavesIncreased: group!.after.minimumWaves > group!.before.minimumWaves,
  };
}

describe('query batch wave composition corpus v1', () => {
  it('composes payload request counts into pool wave estimates and matches independent labels', () => {
    const corpus = loadCorpus();
    const payloadPairs: { predicted: boolean; expected: boolean }[] = [];
    const wavePairs: { predicted: boolean; expected: boolean }[] = [];
    let payloadInconclusiveCases = 0;
    let waveUnavailableOrInconclusiveCases = 0;

    for (const item of corpus.cases) {
      const composed = composeCase(item);
      expect(composed.payloadResult.status, `${item.id}: payload status`).toBe(
        item.expected.payloadStatus,
      );
      expect(canonical(composed.payloadResult.diagnostics), `${item.id}: payload diagnostics`).toBe(
        canonical(item.expected.payloadDiagnostics),
      );
      for (const diagnostic of composed.payloadResult.diagnostics) {
        expect(diagnostic.evidenceLevel).toBe('model_inferred');
      }

      if (item.expected.payloadStatus === 'inconclusive') {
        payloadInconclusiveCases += 1;
        expect(composed.predictedPayloadCountIncreased).toBeNull();
      } else {
        payloadPairs.push({
          predicted: composed.predictedPayloadCountIncreased!,
          expected: item.expected.payloadCountIncreased!,
        });
      }

      if (item.expected.waveStatus === 'unavailable') {
        waveUnavailableOrInconclusiveCases += 1;
        expect(composed.waveResult).toBeNull();
        expect(composed.predictedMinimumWavesIncreased).toBeNull();
      } else if (item.expected.waveStatus === 'inconclusive') {
        waveUnavailableOrInconclusiveCases += 1;
        expect(composed.waveResult?.status).toBe('inconclusive');
        expect(composed.predictedMinimumWavesIncreased).toBeNull();
      } else {
        expect(composed.waveResult?.status, `${item.id}: wave status`).toBe('complete');
        if (composed.waveResult?.status === 'complete') {
          expect(composed.waveResult.groups).toEqual([item.expected.waveGroup]);
        }
        wavePairs.push({
          predicted: composed.predictedMinimumWavesIncreased!,
          expected: item.expected.minimumWavesIncreased!,
        });
      }
    }

    const payloadScores = scoreBinary(payloadPairs);
    const waveScores = scoreBinary(wavePairs);

    console.info('query batch wave composition corpus scores', {
      payload: payloadScores,
      payloadInconclusiveCases,
      wave: waveScores,
      waveUnavailableOrInconclusiveCases,
    });

    expect(payloadScores).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      trueNegatives: 1,
      precision: 1,
      recall: 1,
    });
    expect(payloadInconclusiveCases).toBe(1);
    expect(waveScores).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      trueNegatives: 2,
      precision: 1,
      recall: 1,
    });
    expect(waveUnavailableOrInconclusiveCases).toBe(3);
  });

  it('catches a deliberately wrong label in the wave scorer', () => {
    const corpus = loadCorpus();
    const wavePairs = corpus.cases
      .filter((item) => item.expected.waveStatus === 'complete')
      .map((item) => {
        const composed = composeCase(item);
        const wrongExpected =
          item.id === 'shared-pool-spare-capacity-absorbs-extra-request'
            ? true
            : item.expected.minimumWavesIncreased!;
        return {
          predicted: composed.predictedMinimumWavesIncreased!,
          expected: wrongExpected,
        };
      });

    expect(scoreBinary(wavePairs)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 1,
      trueNegatives: 1,
      precision: 1,
      recall: 0.5,
    });
  });
});
