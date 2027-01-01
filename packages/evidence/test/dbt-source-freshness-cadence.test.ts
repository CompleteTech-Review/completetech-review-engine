import { describe, expect, it } from 'vitest';
import {
  compareDbtSourceFreshnessCadence,
  DBT_SOURCE_FRESHNESS_CADENCE_VERSION,
  type DbtFreshnessCadenceManifest,
  type DbtFreshnessSchedule,
} from '../src/dbt-source-freshness-cadence.js';
import type { DbtSourceFreshnessRecord } from '../src/dbt-source-freshness.js';

const ORDERS = 'source.shop.raw.orders';
const EVENTS = 'source.shop.raw.events';

const manifest = (
  sources: readonly DbtSourceFreshnessRecord[],
  schedules: DbtFreshnessCadenceManifest['schedules'],
): DbtFreshnessCadenceManifest => ({ sources, schedules });

const sched = (
  evaluation_offsets_minutes: readonly number[],
  options: Omit<DbtFreshnessSchedule, 'evaluation_offsets_minutes'> = {},
): DbtFreshnessSchedule => ({
  last_loaded_at_minutes: 1000,
  evaluation_offsets_minutes,
  ...options,
});

const ordersRecord = (
  freshness: DbtSourceFreshnessRecord['freshness'],
  unique_id = ORDERS,
): DbtSourceFreshnessRecord =>
  freshness === undefined
    ? { unique_id, resource_type: 'source' }
    : { unique_id, resource_type: 'source', freshness };

describe('dbt source freshness cadence', () => {
  it('detects a warning interval skipped due to a schedule change', () => {
    const thresholds = {
      warn_after: { count: 1, period: 'hour' as const },
      error_after: { count: 2, period: 'hour' as const },
    };
    const result = compareDbtSourceFreshnessCadence({
      base: manifest([ordersRecord(thresholds)], { [ORDERS]: sched([30, 90, 150]) }),
      head: manifest([ordersRecord(thresholds)], { [ORDERS]: sched([30, 150]) }),
    });

    expect(result).toEqual({
      validatorVersion: DBT_SOURCE_FRESHNESS_CADENCE_VERSION,
      evidenceLevel: 'model_inferred',
      diagnostics: [],
      findings: [
        {
          code: 'warning-interval-skipped',
          source_id: ORDERS,
          cause: 'schedule-changed',
          base_warn_minutes: 60,
          base_error_minutes: 120,
          head_warn_minutes: 60,
          head_error_minutes: 120,
          base_warning_offsets_minutes: [90],
          head_transition: {
            from_offset_minutes: 30,
            to_offset_minutes: 150,
            from_instant_minutes: 1030,
            to_instant_minutes: 1150,
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('distinguishes changed thresholds and combined schedule plus threshold changes', () => {
    const baseThresholds = {
      warn_after: { count: 60, period: 'minute' as const },
      error_after: { count: 2, period: 'hour' as const },
    };
    const tightenedThresholds = {
      warn_after: { count: 2, period: 'hour' as const },
      error_after: { count: 2, period: 'hour' as const },
    };
    const thresholdOnly = compareDbtSourceFreshnessCadence({
      base: manifest([ordersRecord(baseThresholds)], { [ORDERS]: sched([60, 90, 150]) }),
      head: manifest([ordersRecord(tightenedThresholds)], { [ORDERS]: sched([60, 90, 150]) }),
    });
    expect(thresholdOnly.findings).toMatchObject([
      {
        source_id: ORDERS,
        cause: 'thresholds-changed',
        base_warn_minutes: 60,
        base_error_minutes: 120,
        head_warn_minutes: 120,
        head_error_minutes: 120,
        head_transition: {
          from_offset_minutes: 90,
          to_offset_minutes: 150,
          from_instant_minutes: 1090,
          to_instant_minutes: 1150,
        },
      },
    ]);

    const both = compareDbtSourceFreshnessCadence({
      base: manifest([ordersRecord(baseThresholds)], { [ORDERS]: sched([30, 90, 150]) }),
      head: manifest([ordersRecord(tightenedThresholds)], { [ORDERS]: sched([30, 150]) }),
    });
    expect(both.findings).toMatchObject([
      {
        source_id: ORDERS,
        cause: 'schedule-and-thresholds-changed',
      },
    ]);
  });

  it('applies exact threshold equality with strict greater-than semantics', () => {
    const thresholds = {
      warn_after: { count: 60, period: 'minute' as const },
      error_after: { count: 120, period: 'minute' as const },
    };
    // At offset 60: healthy (60 is not > 60). At offset 120: warn (120 > 60, not > 120). At 121: error.
    const keptWarningAtErrorBoundary = compareDbtSourceFreshnessCadence({
      base: manifest([ordersRecord(thresholds)], { [ORDERS]: sched([60, 120, 121]) }),
      head: manifest([ordersRecord(thresholds)], { [ORDERS]: sched([60, 120, 121]) }),
    });
    expect(keptWarningAtErrorBoundary.findings).toEqual([]);

    const skippedWarningAtExactBoundaries = compareDbtSourceFreshnessCadence({
      base: manifest([ordersRecord(thresholds)], { [ORDERS]: sched([60, 120, 121]) }),
      head: manifest([ordersRecord(thresholds)], { [ORDERS]: sched([60, 121]) }),
    });
    expect(skippedWarningAtExactBoundaries.findings).toMatchObject([
      {
        source_id: ORDERS,
        cause: 'schedule-changed',
        base_warning_offsets_minutes: [120],
        head_transition: {
          from_offset_minutes: 60,
          to_offset_minutes: 121,
          from_instant_minutes: 1060,
          to_instant_minutes: 1121,
        },
      },
    ]);
  });

  it('handles mixed time units (minute, hour, day)', () => {
    const baseThresholds = {
      warn_after: { count: 1, period: 'day' as const }, // 1440 min
      error_after: { count: 25, period: 'hour' as const }, // 1500 min
    };
    const headThresholds = {
      warn_after: { count: 1440, period: 'minute' as const },
      error_after: { count: 1500, period: 'minute' as const },
    };
    const result = compareDbtSourceFreshnessCadence({
      base: manifest([ordersRecord(baseThresholds)], { [ORDERS]: sched([1400, 1470, 1600]) }),
      head: manifest([ordersRecord(headThresholds)], { [ORDERS]: sched([1400, 1600]) }),
    });
    expect(result.findings).toMatchObject([
      {
        source_id: ORDERS,
        cause: 'schedule-changed',
        base_warn_minutes: 1440,
        base_error_minutes: 1500,
        head_warn_minutes: 1440,
        head_error_minutes: 1500,
      },
    ]);
  });

  it('supports irregular gaps and unsorted evaluation offsets deterministically', () => {
    const thresholds = {
      warn_after: { count: 15, period: 'minute' as const },
      error_after: { count: 47, period: 'minute' as const },
    };
    const result = compareDbtSourceFreshnessCadence({
      base: manifest([ordersRecord(thresholds)], {
        [ORDERS]: sched([200, 3, 21, 5, 48]),
      }),
      head: manifest([ordersRecord(thresholds)], {
        [ORDERS]: sched([200, 12, 48, 0]),
      }),
    });
    expect(result.findings).toMatchObject([
      {
        source_id: ORDERS,
        cause: 'schedule-changed',
        base_warning_offsets_minutes: [21],
        head_transition: {
          from_offset_minutes: 12,
          to_offset_minutes: 48,
          from_instant_minutes: 1012,
          to_instant_minutes: 1048,
        },
      },
    ]);
  });

  it('treats skipped invocations as absent observations', () => {
    const thresholds = {
      warn_after: { count: 1, period: 'hour' as const },
      error_after: { count: 2, period: 'hour' as const },
    };
    const result = compareDbtSourceFreshnessCadence({
      base: manifest([ordersRecord(thresholds)], {
        [ORDERS]: sched([30, 90, 150]),
      }),
      head: manifest([ordersRecord(thresholds)], {
        [ORDERS]: sched([30, 90, 150], { skipped_offsets_minutes: [90] }),
      }),
    });
    expect(result.findings).toMatchObject([
      {
        source_id: ORDERS,
        cause: 'schedule-changed',
        base_warning_offsets_minutes: [90],
        head_transition: {
          from_offset_minutes: 30,
          to_offset_minutes: 150,
          from_instant_minutes: 1030,
          to_instant_minutes: 1150,
        },
      },
    ]);
  });

  it('preserves unknown, disabled, missing-threshold, and missing-load-origin diagnostics', () => {
    const thresholds = {
      warn_after: { count: 1, period: 'hour' as const },
      error_after: { count: 2, period: 'hour' as const },
    };
    const missingOrigin = compareDbtSourceFreshnessCadence({
      base: manifest([ordersRecord(thresholds)], { [ORDERS]: sched([30, 90, 150]) }),
      head: manifest([ordersRecord(thresholds)], {
        [ORDERS]: { last_loaded_at_minutes: null, evaluation_offsets_minutes: [30, 150] },
      }),
    });
    expect(missingOrigin.findings).toEqual([]);
    expect(missingOrigin.diagnostics).toEqual([
      {
        code: 'unavailable-schedule',
        source_id: ORDERS,
        side: 'head',
        reason: 'missing-load-origin',
        evidenceLevel: 'model_inferred',
      },
    ]);

    const disabledAndUnknown = compareDbtSourceFreshnessCadence({
      base: manifest([ordersRecord(null), { unique_id: EVENTS, freshness_resolved: false }], {
        [ORDERS]: sched([30, 90, 150]),
        [EVENTS]: null,
      }),
      head: manifest(
        [ordersRecord({ warn_after: { count: 1, period: 'hour' } }), { unique_id: EVENTS }],
        {
          [ORDERS]: sched([30, 150]),
        },
      ),
    });
    expect(disabledAndUnknown.findings).toEqual([]);
    expect(disabledAndUnknown.diagnostics).toEqual([
      {
        code: 'unavailable-effective-freshness',
        source_id: EVENTS,
        side: 'base',
        reason: 'unresolved-freshness',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-schedule',
        source_id: EVENTS,
        side: 'base',
        reason: 'disabled-schedule',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-effective-freshness',
        source_id: EVENTS,
        side: 'head',
        reason: 'missing-effective-freshness',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-schedule',
        source_id: EVENTS,
        side: 'head',
        reason: 'missing-schedule',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'inactive-freshness-check',
        source_id: ORDERS,
        side: 'base',
        reason: 'disabled-check',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-effective-freshness',
        source_id: ORDERS,
        side: 'head',
        field: 'error_after',
        reason: 'missing-effective-threshold',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores non-retained sources when source identity changes', () => {
    const thresholds = {
      warn_after: { count: 1, period: 'hour' as const },
      error_after: { count: 2, period: 'hour' as const },
    };
    const renamed = 'source.shop.raw.orders_v2';
    const result = compareDbtSourceFreshnessCadence({
      base: manifest([ordersRecord(thresholds, ORDERS)], { [ORDERS]: sched([30, 90, 150]) }),
      head: manifest([ordersRecord(thresholds, renamed)], { [renamed]: sched([30, 150]) }),
    });
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects project-name schedule keys and overflow values', () => {
    const thresholds = {
      warn_after: { count: 1, period: 'hour' as const },
      error_after: { count: 2, period: 'hour' as const },
    };
    expect(() =>
      compareDbtSourceFreshnessCadence({
        base: manifest([ordersRecord(thresholds)], { shop: sched([30, 90, 150]) }),
        head: manifest([ordersRecord(thresholds)], { [ORDERS]: sched([30, 150]) }),
      }),
    ).toThrow(/unique_id/);

    expect(() =>
      compareDbtSourceFreshnessCadence({
        base: manifest(
          [
            ordersRecord({
              warn_after: { count: Number.MAX_SAFE_INTEGER, period: 'day' },
              error_after: { count: 2, period: 'day' },
            }),
          ],
          { [ORDERS]: sched([30, 90, 150]) },
        ),
        head: manifest([ordersRecord(thresholds)], { [ORDERS]: sched([30, 150]) }),
      }),
    ).toThrow(/overflow/);

    expect(() =>
      compareDbtSourceFreshnessCadence({
        base: manifest([ordersRecord(thresholds)], {
          [ORDERS]: sched([10], { last_loaded_at_minutes: Number.MAX_SAFE_INTEGER - 5 }),
        }),
        head: manifest([ordersRecord(thresholds)], { [ORDERS]: sched([30, 150]) }),
      }),
    ).toThrow(/overflow/);
  });

  it('does not leak extra input fields into output', () => {
    const thresholds = {
      warn_after: { count: 1, period: 'hour' as const },
      error_after: { count: 2, period: 'hour' as const },
    };
    const result = compareDbtSourceFreshnessCadence({
      base: manifest(
        [{ ...ordersRecord(thresholds), raw_code: 'private SQL' } as DbtSourceFreshnessRecord],
        { [ORDERS]: sched([30, 90, 150]) },
      ),
      head: manifest([ordersRecord(thresholds)], { [ORDERS]: sched([30, 150]) }),
    });
    expect(JSON.stringify(result)).not.toContain('private SQL');
  });
});
