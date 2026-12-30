import { describe, expect, it } from 'vitest';
import {
  type TokenCostProvenance,
  type TokenProjection,
  type TokenRate,
} from '../src/token-cost-estimate.js';
import {
  estimateTokenBreakdown,
  TOKEN_ESTIMATE_BREAKDOWN_MAX_ITEMS,
} from '../src/token-estimate-breakdown.js';

const provenance: TokenCostProvenance = { repository: 'example-repo', revision: 'rev-abc123' };
const rates: TokenRate[] = [
  {
    model: 'shared',
    revision: 'r1',
    currency: 'USD',
    tokensPerRate: '3',
    inputMinor: '1',
    outputMinor: '2',
  },
  {
    model: 'shared',
    revision: 'r2',
    currency: 'EUR',
    tokensPerRate: '2',
    inputMinor: '3',
    outputMinor: '1',
  },
  {
    model: 'other',
    revision: 'r1',
    currency: 'USD',
    tokensPerRate: '2',
    inputMinor: '1',
    outputMinor: '0',
  },
];

const observation = (
  overrides: Partial<{ stage: string; observationId: string; projection: TokenProjection }> = {},
) => ({
  stage: 'review',
  observationId: 'obs-1',
  projection: {
    model: 'shared',
    revision: 'r1',
    before: { input: '0', output: '0' },
    after: { input: '1', output: '0' },
  },
  ...overrides,
});

describe('stage token estimate breakdown', () => {
  it('coalesces repeated exact revisions per stage and reconciles stage gross totals', () => {
    const result = estimateTokenBreakdown(
      {
        rates,
        observations: [
          observation(),
          observation({
            observationId: 'obs-2',
            projection: {
              model: 'shared',
              revision: 'r1',
              before: { input: '1', output: '0' },
              after: { input: '3', output: '0' },
            },
          }),
          observation({
            stage: 'summarize',
            observationId: 'obs-3',
            projection: {
              model: 'shared',
              revision: 'r2',
              before: { input: '4', output: '0' },
              after: { input: '0', output: '0' },
            },
          }),
        ],
      },
      provenance,
    );

    expect(
      result.report.stages.map(({ stage, report }) => [stage, report.estimateCount, report.totals]),
    ).toEqual([
      [
        'review',
        1,
        [
          {
            currency: 'USD',
            estimateCount: 1,
            added: { numerator: '1', denominator: '1' },
            reduced: { numerator: '0', denominator: '1' },
          },
        ],
      ],
      [
        'summarize',
        1,
        [
          {
            currency: 'EUR',
            estimateCount: 1,
            added: { numerator: '0', denominator: '1' },
            reduced: { numerator: '6', denominator: '1' },
          },
        ],
      ],
    ]);
    expect(result.report.grossByCurrency).toEqual([
      {
        currency: 'EUR',
        added: { numerator: '0', denominator: '1' },
        reduced: { numerator: '6', denominator: '1' },
      },
      {
        currency: 'USD',
        added: { numerator: '1', denominator: '1' },
        reduced: { numerator: '0', denominator: '1' },
      },
    ]);
  });

  it('keeps offsetting changes gross, separates currencies, and preserves fractional minor units', () => {
    const result = estimateTokenBreakdown(
      {
        rates,
        observations: [
          observation({
            observationId: 'plus',
            projection: {
              model: 'shared',
              revision: 'r1',
              before: { input: '0', output: '0' },
              after: { input: '1', output: '0' },
            },
          }),
          observation({
            stage: 'later',
            observationId: 'minus',
            projection: {
              model: 'shared',
              revision: 'r1',
              before: { input: '1', output: '0' },
              after: { input: '0', output: '0' },
            },
          }),
          observation({
            stage: 'later',
            observationId: 'fraction',
            projection: {
              model: 'other',
              revision: 'r1',
              before: { input: '0', output: '0' },
              after: { input: '1', output: '0' },
            },
          }),
          observation({
            stage: 'later',
            observationId: 'eur',
            projection: {
              model: 'shared',
              revision: 'r2',
              before: { input: '0', output: '0' },
              after: { input: '1', output: '0' },
            },
          }),
        ],
      },
      provenance,
    );
    expect(result.report.grossByCurrency).toEqual([
      {
        currency: 'EUR',
        added: { numerator: '3', denominator: '2' },
        reduced: { numerator: '0', denominator: '1' },
      },
      {
        currency: 'USD',
        added: { numerator: '5', denominator: '6' },
        reduced: { numerator: '1', denominator: '3' },
      },
    ]);
  });

  it('retains an unpriced exact revision diagnostic on its stage', () => {
    const result = estimateTokenBreakdown(
      {
        rates: [],
        observations: [
          observation({
            stage: 'implement',
            projection: {
              model: 'shared',
              revision: 'unpriced-revision',
              before: { input: '0', output: '0' },
              after: { input: '2', output: '0' },
            },
          }),
        ],
      },
      provenance,
    );
    expect(result.report.stages[0]?.report.diagnostics).toEqual([
      { code: 'missing-price', model: 'shared', revision: 'unpriced-revision' },
    ]);
    expect(result.report.stages[0]?.report.coverage).toBe('partial');
    expect(result.report.grossByCurrency).toEqual([]);
  });

  it('rejects duplicate observations, malformed entries and lists beyond the bound', () => {
    expect(TOKEN_ESTIMATE_BREAKDOWN_MAX_ITEMS).toBe(1000);
    expect(() =>
      estimateTokenBreakdown({ rates, observations: [observation(), observation()] }, provenance),
    ).toThrow('invalid normalized input');
    expect(() =>
      estimateTokenBreakdown(
        { rates, observations: [observation({ observationId: '../bad' })] },
        provenance,
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      estimateTokenBreakdown({ rates, observations: Array(1001).fill(observation()) }, provenance),
    ).toThrow('invalid normalized input');
  });
});
