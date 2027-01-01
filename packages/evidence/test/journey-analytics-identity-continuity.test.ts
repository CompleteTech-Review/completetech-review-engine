import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkJourneyAnalyticsIdentityContinuity,
  JOURNEY_ANALYTICS_IDENTITY_CONTINUITY_VERSION,
  type JourneyAnalyticsIdentityContinuityInput,
} from '../src/journey-analytics-identity-continuity.js';

interface LabeledCase {
  readonly id: string;
  readonly label: 'clean' | 'mismatch' | 'missing' | 'inconclusive';
  readonly input: JourneyAnalyticsIdentityContinuityInput;
}

interface SyntheticFixture {
  readonly schemaVersion: string;
  readonly cases: readonly LabeledCase[];
}

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(
  here,
  '../../../fixtures/evaluation/journey-analytics-identity-continuity-v1.json',
);

function loadFixture(): SyntheticFixture {
  return JSON.parse(readFileSync(fixturePath, 'utf8')) as SyntheticFixture;
}

const rule = {
  flowId: 'checkout',
  startEvent: 'checkout_started',
  completionEvent: 'checkout_completed',
  properties: ['correlation_id'],
} as const;

describe('journey analytics identity continuity', () => {
  it('flags two concurrent attempts whose correlation values are exchanged without leaking value tokens', () => {
    const result = checkJourneyAnalyticsIdentityContinuity({
      complete: true,
      rules: [rule],
      events: [
        {
          sequence: 3,
          flowId: 'checkout',
          attemptId: 'attempt-a',
          event: 'checkout_completed',
          location: { path: 'src/checkout/complete.ts', line: 30 },
          properties: [
            { property: 'correlation_id', valueIdentity: 'opaque-secret-b' },
            { property: 'extra_payload', valueIdentity: 'raw-payload-never-emit' },
          ],
        },
        {
          sequence: 1,
          flowId: 'checkout',
          attemptId: 'attempt-a',
          event: 'checkout_started',
          location: { path: 'src/checkout/start.ts', line: 10 },
          properties: [{ property: 'correlation_id', valueIdentity: 'opaque-secret-a' }],
        },
        {
          sequence: 4,
          flowId: 'checkout',
          attemptId: 'attempt-b',
          event: 'checkout_completed',
          location: { path: 'src/checkout/complete.ts', line: 30 },
          properties: [{ property: 'correlation_id', valueIdentity: 'opaque-secret-a' }],
        },
        {
          sequence: 2,
          flowId: 'checkout',
          attemptId: 'attempt-b',
          event: 'checkout_started',
          location: { path: 'src/checkout/start.ts', line: 10 },
          properties: [{ property: 'correlation_id', valueIdentity: 'opaque-secret-b' }],
        },
      ],
    });

    expect(result.validatorVersion).toBe(JOURNEY_ANALYTICS_IDENTITY_CONTINUITY_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'correlation-mismatch',
        flowId: 'checkout',
        attemptId: 'attempt-a',
        startEvent: 'checkout_started',
        completionEvent: 'checkout_completed',
        property: 'correlation_id',
        startLocation: { path: 'src/checkout/start.ts', line: 10 },
        completionLocation: { path: 'src/checkout/complete.ts', line: 30 },
        startSequence: 1,
        completionSequence: 3,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'correlation-mismatch',
        flowId: 'checkout',
        attemptId: 'attempt-b',
        startEvent: 'checkout_started',
        completionEvent: 'checkout_completed',
        property: 'correlation_id',
        startLocation: { path: 'src/checkout/start.ts', line: 10 },
        completionLocation: { path: 'src/checkout/complete.ts', line: 30 },
        startSequence: 2,
        completionSequence: 4,
        evidenceLevel: 'model_inferred',
      },
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('opaque-secret-a');
    expect(serialized).not.toContain('opaque-secret-b');
    expect(serialized).not.toContain('raw-payload-never-emit');
  });

  it('marks repeated starts as ambiguous inconclusive instead of guessing a mismatch', () => {
    const result = checkJourneyAnalyticsIdentityContinuity({
      complete: true,
      rules: [rule],
      events: [
        {
          sequence: 1,
          flowId: 'checkout',
          attemptId: 'attempt-1',
          event: 'checkout_started',
          location: { path: 'src/checkout/start.ts', line: 12 },
          properties: [{ property: 'correlation_id', valueIdentity: 'tok-start-1' }],
        },
        {
          sequence: 2,
          flowId: 'checkout',
          attemptId: 'attempt-1',
          event: 'checkout_started',
          location: { path: 'src/checkout/start.ts', line: 19 },
          properties: [{ property: 'correlation_id', valueIdentity: 'tok-start-2' }],
        },
        {
          sequence: 3,
          flowId: 'checkout',
          attemptId: 'attempt-1',
          event: 'checkout_completed',
          location: { path: 'src/checkout/complete.ts', line: 28 },
          properties: [{ property: 'correlation_id', valueIdentity: 'tok-start-2' }],
        },
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'inconclusive',
        reason: 'ambiguous-duplicate-start',
        flowId: 'checkout',
        attemptId: 'attempt-1',
        startEvent: 'checkout_started',
        completionEvent: 'checkout_completed',
        startLocations: [
          { path: 'src/checkout/start.ts', line: 12 },
          { path: 'src/checkout/start.ts', line: 19 },
        ],
        completionLocation: { path: 'src/checkout/complete.ts', line: 28 },
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('tok-start-1');
    expect(JSON.stringify(result)).not.toContain('tok-start-2');
  });

  it('allows identical opaque values in different flows without cross-flow pairing', () => {
    const result = checkJourneyAnalyticsIdentityContinuity({
      complete: true,
      rules: [
        {
          flowId: 'checkout',
          startEvent: 'started',
          completionEvent: 'completed',
          properties: ['correlation_id'],
        },
        {
          flowId: 'billing',
          startEvent: 'started',
          completionEvent: 'completed',
          properties: ['correlation_id'],
        },
      ],
      events: [
        {
          sequence: 1,
          flowId: 'checkout',
          attemptId: 'attempt-1',
          event: 'started',
          location: { path: 'src/checkout/start.ts', line: 4 },
          properties: [{ property: 'correlation_id', valueIdentity: 'tok-shared' }],
        },
        {
          sequence: 2,
          flowId: 'billing',
          attemptId: 'attempt-1',
          event: 'completed',
          location: { path: 'src/billing/done.ts', line: 14 },
          properties: [{ property: 'correlation_id', valueIdentity: 'tok-shared' }],
        },
      ],
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'inconclusive',
        reason: 'missing-start',
        flowId: 'billing',
        attemptId: 'attempt-1',
        startEvent: 'started',
        completionEvent: 'completed',
        completionLocation: { path: 'src/billing/done.ts', line: 14 },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'inconclusive',
        reason: 'missing-completion',
        flowId: 'checkout',
        attemptId: 'attempt-1',
        startEvent: 'started',
        completionEvent: 'completed',
        startLocation: { path: 'src/checkout/start.ts', line: 4 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('clears the mismatch when given a corrected trace', () => {
    const broken = checkJourneyAnalyticsIdentityContinuity({
      complete: true,
      rules: [rule],
      events: [
        {
          sequence: 1,
          flowId: 'checkout',
          attemptId: 'attempt-1',
          event: 'checkout_started',
          location: { path: 'src/checkout/start.ts', line: 10 },
          properties: [{ property: 'correlation_id', valueIdentity: 'tok-one' }],
        },
        {
          sequence: 2,
          flowId: 'checkout',
          attemptId: 'attempt-1',
          event: 'checkout_completed',
          location: { path: 'src/checkout/complete.ts', line: 25 },
          properties: [{ property: 'correlation_id', valueIdentity: 'tok-two' }],
        },
      ],
    });
    const corrected = checkJourneyAnalyticsIdentityContinuity({
      complete: true,
      rules: [rule],
      events: [
        {
          sequence: 1,
          flowId: 'checkout',
          attemptId: 'attempt-1',
          event: 'checkout_started',
          location: { path: 'src/checkout/start.ts', line: 10 },
          properties: [{ property: 'correlation_id', valueIdentity: 'tok-one' }],
        },
        {
          sequence: 2,
          flowId: 'checkout',
          attemptId: 'attempt-1',
          event: 'checkout_completed',
          location: { path: 'src/checkout/complete.ts', line: 25 },
          properties: [{ property: 'correlation_id', valueIdentity: 'tok-one' }],
        },
      ],
    });

    expect(broken.diagnostics).toHaveLength(1);
    expect(broken.diagnostics[0]?.code).toBe('correlation-mismatch');
    expect(corrected.status).toBe('complete');
    expect(corrected.diagnostics).toEqual([]);
  });

  it('distinguishes missing values on start, completion, or both from mismatches', () => {
    const run = (start?: string | null, completion?: string | null) =>
      checkJourneyAnalyticsIdentityContinuity({
        complete: true,
        rules: [rule],
        events: [
          {
            sequence: 1,
            flowId: 'checkout',
            attemptId: 'attempt-1',
            event: 'checkout_started',
            location: { path: 'src/checkout/start.ts', line: 10 },
            properties:
              start === undefined ? [] : [{ property: 'correlation_id', valueIdentity: start }],
          },
          {
            sequence: 2,
            flowId: 'checkout',
            attemptId: 'attempt-1',
            event: 'checkout_completed',
            location: { path: 'src/checkout/complete.ts', line: 20 },
            properties:
              completion === undefined
                ? []
                : [{ property: 'correlation_id', valueIdentity: completion }],
          },
        ],
      });

    expect(run('tok-a', undefined).diagnostics).toEqual([
      {
        code: 'missing-correlation-value',
        flowId: 'checkout',
        attemptId: 'attempt-1',
        startEvent: 'checkout_started',
        completionEvent: 'checkout_completed',
        property: 'correlation_id',
        missingOn: 'completion',
        startLocation: { path: 'src/checkout/start.ts', line: 10 },
        completionLocation: { path: 'src/checkout/complete.ts', line: 20 },
        startSequence: 1,
        completionSequence: 2,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(run(null, 'tok-a').diagnostics[0]).toMatchObject({
      code: 'missing-correlation-value',
      missingOn: 'start',
    });
    expect(run(undefined, null).diagnostics[0]).toMatchObject({
      code: 'missing-correlation-value',
      missingOn: 'both',
    });
  });

  it('rejects invalid inputs without echoing opaque value tokens', () => {
    expect(() =>
      checkJourneyAnalyticsIdentityContinuity({
        complete: true,
        rules: [rule],
        events: [
          {
            sequence: 1,
            flowId: 'checkout',
            attemptId: 'attempt-1',
            event: 'checkout_started',
            location: { path: '../outside.ts', line: 1 },
            properties: [{ property: 'correlation_id', valueIdentity: 'secret-token-xyz' }],
          },
        ],
      }),
    ).toThrow('invalid location path');

    expect(() =>
      checkJourneyAnalyticsIdentityContinuity({
        complete: true,
        rules: [rule],
        events: [
          {
            sequence: 1,
            flowId: 'checkout',
            attemptId: 'attempt-1',
            event: 'checkout_started',
            location: { path: 'src/checkout/start.ts', line: 1 },
            properties: [
              { property: 'correlation_id', valueIdentity: 'secret-token-1' },
              { property: 'correlation_id', valueIdentity: 'secret-token-2' },
            ],
          },
        ],
      }),
    ).toThrow('duplicate event property');

    expect(() =>
      checkJourneyAnalyticsIdentityContinuity({
        complete: true,
        rules: [rule],
        events: [
          {
            sequence: 1,
            flowId: 'checkout',
            attemptId: 'attempt-1',
            event: 'checkout_started',
            location: { path: 'src/checkout/start.ts', line: 1 },
            properties: [{ property: 'correlation_id', valueIdentity: '   ' }],
          },
        ],
      }),
    ).toThrow('invalid correlation value identity');
  });

  it('measures precision and recall on the labeled synthetic trace fixture', () => {
    const fixture = loadFixture();
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let missingMatches = 0;
    let inconclusiveMatches = 0;
    let expectedMissing = 0;
    let expectedInconclusive = 0;

    for (const testCase of fixture.cases) {
      const result = checkJourneyAnalyticsIdentityContinuity(testCase.input);
      const hasMismatch = result.diagnostics.some((d) => d.code === 'correlation-mismatch');
      const hasMissing = result.diagnostics.some((d) => d.code === 'missing-correlation-value');
      const isInconclusive = result.status === 'inconclusive';

      if (testCase.label === 'mismatch') {
        if (hasMismatch) truePositives += 1;
        else falseNegatives += 1;
      } else if (hasMismatch) {
        falsePositives += 1;
      }

      if (testCase.label === 'missing') {
        expectedMissing += 1;
        if (hasMissing && !hasMismatch && !isInconclusive) missingMatches += 1;
      }

      if (testCase.label === 'inconclusive') {
        expectedInconclusive += 1;
        if (isInconclusive && !hasMismatch && !hasMissing) inconclusiveMatches += 1;
      }
    }

    const precision = truePositives / (truePositives + falsePositives);
    const recall = truePositives / (truePositives + falseNegatives);

    expect(precision).toBe(1);
    expect(recall).toBe(1);
    expect(missingMatches).toBe(expectedMissing);
    expect(inconclusiveMatches).toBe(expectedInconclusive);
  });
});
