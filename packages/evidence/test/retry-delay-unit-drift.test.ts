import { describe, expect, it } from 'vitest';
import {
  compareRetryDelayUnitDrift,
  RETRY_DELAY_UNIT_DRIFT_VERSION,
  type RetryDelayUnitDriftPolicy,
  type RetryDelayUnitDriftSource,
} from '../src/retry-delay-unit-drift.js';

const baseSource: RetryDelayUnitDriftSource = {
  repository: 'repo',
  revision: 'base123',
  path: 'config/retry.yaml',
  line: 10,
};

const headSource: RetryDelayUnitDriftSource = {
  repository: 'repo',
  revision: 'head456',
  path: 'config/retry.yaml',
  line: 14,
};

const baseStepSource = (line: number): RetryDelayUnitDriftSource => ({
  ...baseSource,
  line,
});

const headStepSource = (line: number): RetryDelayUnitDriftSource => ({
  ...headSource,
  line,
});

const policy = (overrides: Partial<RetryDelayUnitDriftPolicy> = {}): RetryDelayUnitDriftPolicy => ({
  identity: 'billing-webhook',
  source: baseSource,
  unit: 'seconds',
  defaultsResolved: true,
  complete: true,
  schedule: [
    { position: 1, literalDelay: 2, source: baseStepSource(11) },
    { position: 2, literalDelay: 5, source: baseStepSource(12) },
  ],
  ...overrides,
});

const run = (
  before: RetryDelayUnitDriftPolicy[],
  after: RetryDelayUnitDriftPolicy[],
  beforeComplete = true,
  afterComplete = true,
) =>
  compareRetryDelayUnitDrift({
    before: { complete: beforeComplete, policies: before },
    after: { complete: afterComplete, policies: after },
  });

describe('compareRetryDelayUnitDrift', () => {
  it('flags unchanged literals when the unit changes from seconds to milliseconds', () => {
    const result = run(
      [policy()],
      [
        policy({
          source: headSource,
          unit: 'milliseconds',
          schedule: [
            { position: 1, literalDelay: 2, source: headStepSource(15) },
            { position: 2, literalDelay: 5, source: headStepSource(16) },
          ],
        }),
      ],
    );

    expect(result).toEqual({
      validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      status: 'complete',
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'unit-drift-delay-change',
          identity: 'billing-webhook',
          position: 1,
          literalDelay: 2,
          beforeUnit: 'seconds',
          afterUnit: 'milliseconds',
          beforeRawDelayMs: 2000,
          afterRawDelayMs: 2,
          beforeEffectiveDelayMs: 2000,
          afterEffectiveDelayMs: 2,
          beforeSource: baseStepSource(11),
          afterSource: headStepSource(15),
          evidenceLevel: 'static_tool',
          validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
        },
        {
          code: 'unit-drift-delay-change',
          identity: 'billing-webhook',
          position: 2,
          literalDelay: 5,
          beforeUnit: 'seconds',
          afterUnit: 'milliseconds',
          beforeRawDelayMs: 5000,
          afterRawDelayMs: 5,
          beforeEffectiveDelayMs: 5000,
          afterEffectiveDelayMs: 5,
          beforeSource: baseStepSource(12),
          afterSource: headStepSource(16),
          evidenceLevel: 'static_tool',
          validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
        },
      ],
    });
  });

  it('flags unchanged literals when the unit changes from milliseconds to seconds', () => {
    const result = run(
      [
        policy({
          unit: 'ms',
          schedule: [{ position: 1, literalDelay: 500, source: baseStepSource(20) }],
        }),
      ],
      [
        policy({
          source: headSource,
          unit: 's',
          schedule: [{ position: 1, literalDelay: 500, source: headStepSource(24) }],
        }),
      ],
    );

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'unit-drift-delay-change',
        identity: 'billing-webhook',
        position: 1,
        literalDelay: 500,
        beforeUnit: 'milliseconds',
        afterUnit: 'seconds',
        beforeRawDelayMs: 500,
        afterRawDelayMs: 500_000,
        beforeEffectiveDelayMs: 500,
        afterEffectiveDelayMs: 500_000,
        beforeSource: baseStepSource(20),
        afterSource: headStepSource(24),
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
    ]);
  });

  it('does not flag correctly rescaled literals across unit changes', () => {
    const result = run(
      [
        policy({
          unit: 'seconds',
          cap: 10,
          schedule: [
            { position: 1, literalDelay: 1 },
            { position: 2, literalDelay: 4 },
          ],
        }),
      ],
      [
        policy({
          source: headSource,
          unit: 'milliseconds',
          cap: 10_000,
          schedule: [
            { position: 1, literalDelay: 1000 },
            { position: 2, literalDelay: 4000 },
          ],
        }),
      ],
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('does not flag unchanged zero literals across unit changes', () => {
    const result = run(
      [
        policy({
          unit: 'seconds',
          schedule: [{ position: 1, literalDelay: 0 }],
        }),
      ],
      [
        policy({
          source: headSource,
          unit: 'milliseconds',
          schedule: [{ position: 1, literalDelay: 0 }],
        }),
      ],
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('does not flag drift when a cap masks the changed raw delay', () => {
    const result = run(
      [
        policy({
          unit: 'milliseconds',
          cap: 1000,
          schedule: [{ position: 1, literalDelay: 2000, source: baseStepSource(11) }],
        }),
      ],
      [
        policy({
          source: headSource,
          unit: 'seconds',
          cap: 1,
          schedule: [{ position: 1, literalDelay: 2000, source: headStepSource(15) }],
        }),
      ],
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('flags drift when only one revision hits the cap and effective waits differ', () => {
    const result = run(
      [
        policy({
          unit: 'seconds',
          cap: 3,
          schedule: [{ position: 1, literalDelay: 5, source: baseStepSource(11) }],
        }),
      ],
      [
        policy({
          source: headSource,
          unit: 'milliseconds',
          cap: 3000,
          schedule: [{ position: 1, literalDelay: 5, source: headStepSource(15) }],
        }),
      ],
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'unit-drift-delay-change',
        identity: 'billing-webhook',
        position: 1,
        literalDelay: 5,
        beforeUnit: 'seconds',
        afterUnit: 'milliseconds',
        beforeRawDelayMs: 5000,
        afterRawDelayMs: 5,
        beforeEffectiveDelayMs: 3000,
        afterEffectiveDelayMs: 5,
        beforeCapMs: 3000,
        afterCapMs: 3000,
        beforeSource: baseStepSource(11),
        afterSource: headStepSource(15),
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
    ]);
  });

  it('falls back to policy source coordinates when step source is omitted', () => {
    const result = run(
      [policy({ schedule: [{ position: 1, literalDelay: 3 }] })],
      [
        policy({
          source: headSource,
          unit: 'milliseconds',
          schedule: [{ position: 1, literalDelay: 3 }],
        }),
      ],
    );

    expect(result.diagnostics).toMatchObject([
      {
        code: 'unit-drift-delay-change',
        beforeSource: baseSource,
        afterSource: headSource,
      },
    ]);
  });

  it('does not flag when the unit is unchanged or when the literal also changed', () => {
    const sameUnit = run(
      [policy({ unit: 'seconds', schedule: [{ position: 1, literalDelay: 2 }] })],
      [
        policy({
          source: headSource,
          unit: 'seconds',
          schedule: [{ position: 1, literalDelay: 5 }],
        }),
      ],
    );
    expect(sameUnit).toMatchObject({ status: 'complete', diagnostics: [] });

    const differentLiteral = run(
      [policy({ unit: 'seconds', schedule: [{ position: 1, literalDelay: 2 }] })],
      [
        policy({
          source: headSource,
          unit: 'milliseconds',
          schedule: [{ position: 1, literalDelay: 500 }],
        }),
      ],
    );
    expect(differentLiteral).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('reports partial schedules as incomplete while still checking matched positions', () => {
    const unmatchedPosition = run(
      [
        policy({
          schedule: [
            { position: 1, literalDelay: 2, source: baseStepSource(11) },
            { position: 2, literalDelay: 4, source: baseStepSource(12) },
          ],
        }),
      ],
      [
        policy({
          source: headSource,
          unit: 'milliseconds',
          schedule: [
            { position: 1, literalDelay: 2, source: headStepSource(15) },
            { position: 3, literalDelay: 8, source: headStepSource(17) },
          ],
        }),
      ],
    );

    expect(unmatchedPosition.status).toBe('incomplete');
    expect(unmatchedPosition.diagnostics).toEqual([
      {
        code: 'unit-drift-delay-change',
        identity: 'billing-webhook',
        position: 1,
        literalDelay: 2,
        beforeUnit: 'seconds',
        afterUnit: 'milliseconds',
        beforeRawDelayMs: 2000,
        afterRawDelayMs: 2,
        beforeEffectiveDelayMs: 2000,
        afterEffectiveDelayMs: 2,
        beforeSource: baseStepSource(11),
        afterSource: headStepSource(15),
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
      {
        code: 'incomplete',
        identity: 'billing-webhook',
        position: 2,
        reason: 'partial-schedule',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
      {
        code: 'incomplete',
        identity: 'billing-webhook',
        position: 3,
        reason: 'partial-schedule',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
    ]);

    const flaggedPartial = run(
      [policy({ complete: false })],
      [policy({ source: headSource, unit: 'milliseconds' })],
    );
    expect(flaggedPartial.status).toBe('incomplete');
    expect(flaggedPartial.diagnostics).toContainEqual({
      code: 'incomplete',
      identity: 'billing-webhook',
      reason: 'partial-schedule',
      evidenceLevel: 'static_tool',
      validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
    });
  });

  it('treats duplicate policy identities and duplicate retry positions as incomplete', () => {
    const duplicatePolicy = run(
      [policy({ source: baseStepSource(10) }), policy({ source: baseStepSource(30) })],
      [policy({ source: headSource, unit: 'milliseconds' })],
    );
    expect(duplicatePolicy.status).toBe('incomplete');
    expect(duplicatePolicy.diagnostics).toEqual([
      {
        code: 'incomplete',
        identity: 'billing-webhook',
        reason: 'duplicate-identity',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
    ]);

    const duplicatePosition = run(
      [
        policy({
          schedule: [
            { position: 1, literalDelay: 2 },
            { position: 1, literalDelay: 3 },
            { position: 2, literalDelay: 5 },
          ],
        }),
      ],
      [
        policy({
          source: headSource,
          unit: 'milliseconds',
          schedule: [
            { position: 1, literalDelay: 2 },
            { position: 2, literalDelay: 5 },
          ],
        }),
      ],
    );
    expect(duplicatePosition.status).toBe('incomplete');
    expect(duplicatePosition.diagnostics).toEqual([
      {
        code: 'incomplete',
        identity: 'billing-webhook',
        position: 1,
        reason: 'duplicate-identity',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
      {
        code: 'unit-drift-delay-change',
        identity: 'billing-webhook',
        position: 2,
        literalDelay: 5,
        beforeUnit: 'seconds',
        afterUnit: 'milliseconds',
        beforeRawDelayMs: 5000,
        afterRawDelayMs: 5,
        beforeEffectiveDelayMs: 5000,
        afterEffectiveDelayMs: 5,
        beforeSource: baseSource,
        afterSource: headSource,
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
    ]);
  });

  it('treats unsafe seconds-to-milliseconds conversions as incomplete', () => {
    const unsafeDelay = Math.floor(Number.MAX_SAFE_INTEGER / 1000) + 1;
    const delayResult = run(
      [
        policy({
          unit: 'seconds',
          schedule: [{ position: 1, literalDelay: unsafeDelay }],
        }),
      ],
      [
        policy({
          source: headSource,
          unit: 'milliseconds',
          schedule: [{ position: 1, literalDelay: unsafeDelay }],
        }),
      ],
    );
    expect(delayResult.status).toBe('incomplete');
    expect(delayResult.diagnostics).toEqual([
      {
        code: 'incomplete',
        identity: 'billing-webhook',
        position: 1,
        reason: 'unsafe-conversion',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
    ]);

    const capResult = run(
      [
        policy({
          unit: 'seconds',
          cap: unsafeDelay,
          schedule: [{ position: 1, literalDelay: 1 }],
        }),
      ],
      [
        policy({
          source: headSource,
          unit: 'milliseconds',
          cap: 1000,
          schedule: [{ position: 1, literalDelay: 1 }],
        }),
      ],
    );
    expect(capResult.status).toBe('incomplete');
    expect(capResult.diagnostics).toEqual([
      {
        code: 'incomplete',
        identity: 'billing-webhook',
        reason: 'unsafe-conversion',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
    ]);
  });

  it('treats unknown or missing units as incomplete', () => {
    const missingUnit: RetryDelayUnitDriftPolicy = {
      identity: 'billing-webhook',
      source: baseSource,
      defaultsResolved: true,
      complete: true,
      schedule: [{ position: 1, literalDelay: 2, source: baseStepSource(11) }],
    };
    const cases: RetryDelayUnitDriftPolicy[] = [
      policy({ unit: 'minutes' }),
      policy({ unit: 'us' }),
      policy({ unit: 'Seconds' }),
      policy({ unit: '' }),
      missingUnit,
    ];
    for (const candidate of cases) {
      const result = run([candidate], [policy({ source: headSource, unit: 'milliseconds' })]);
      expect(result.status).toBe('incomplete');
      expect(result.diagnostics).toEqual([
        {
          code: 'incomplete',
          identity: 'billing-webhook',
          reason: 'unknown-unit',
          evidenceLevel: 'static_tool',
          validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
        },
      ]);
    }
  });

  it('treats incomplete inventories, missing policies, unresolved defaults, and invalid durations as incomplete', () => {
    expect(run([policy()], [policy({ source: headSource })], false).diagnostics).toEqual([
      {
        code: 'incomplete',
        reason: 'incomplete-inventory',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
    ]);

    expect(run([policy()], []).diagnostics).toEqual([
      {
        code: 'incomplete',
        identity: 'billing-webhook',
        reason: 'missing-policy',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
    ]);

    expect(
      run([policy()], [policy({ source: headSource, defaultsResolved: false })]).diagnostics,
    ).toEqual([
      {
        code: 'incomplete',
        identity: 'billing-webhook',
        reason: 'missing-evidence',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
    ]);

    expect(
      run(
        [policy({ schedule: [{ position: 1, literalDelay: 1.5 }] })],
        [
          policy({
            source: headSource,
            unit: 'milliseconds',
            schedule: [{ position: 1, literalDelay: 1 }],
          }),
        ],
      ).diagnostics,
    ).toEqual([
      {
        code: 'incomplete',
        identity: 'billing-webhook',
        position: 1,
        reason: 'invalid-duration',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
    ]);

    expect(
      run([policy({ cap: -1 })], [policy({ source: headSource, unit: 'milliseconds', cap: 100 })])
        .diagnostics,
    ).toEqual([
      {
        code: 'incomplete',
        identity: 'billing-webhook',
        reason: 'invalid-duration',
        evidenceLevel: 'static_tool',
        validatorVersion: RETRY_DELAY_UNIT_DRIFT_VERSION,
      },
    ]);
  });

  it('rejects malformed input shapes and unsafe source paths', () => {
    expect(() =>
      compareRetryDelayUnitDrift({
        before: {
          complete: true,
          policies: [policy({ source: { ...baseSource, path: '../secret' } })],
        },
        after: { complete: true, policies: [] },
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      compareRetryDelayUnitDrift({
        before: { complete: true, policies: [policy({ identity: 'bad identity' })] },
        after: { complete: true, policies: [] },
      }),
    ).toThrow('invalid normalized input');
  });
});
