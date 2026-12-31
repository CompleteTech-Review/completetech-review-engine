import { describe, expect, it } from 'vitest';
import { compareDbtIncrementalPredicateWindows } from '../src/dbt-incremental-predicate-window.js';

const duration = (count: number, unit: string) => ({ count, unit });
const model = (unique_id: string, lookback: unknown, extra: Record<string, unknown> = {}) => ({
  unique_id,
  materialization: 'incremental',
  event_time_column: 'occurred_at',
  time_basis: 'elapsed',
  lookback,
  late_arrival_requirement: duration(7, 'day'),
  ...extra,
});
const manifest = (models: unknown[], complete = true) => ({ models, complete });
const compare = (base: unknown, head: unknown) =>
  compareDbtIncrementalPredicateWindows({ base: base as never, head: head as never });

describe('dbt incremental predicate lookback windows', () => {
  it('treats independently expressed equal durations as unchanged', () => {
    const result = compare(
      manifest([model('model.shop.orders', duration(1, 'week'))]),
      manifest([model('model.shop.orders', duration(168, 'hour'))]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.evidenceLevel).toBe('model_inferred');
  });

  it('does not report a shorter head window that still meets the requirement', () => {
    const result = compare(
      manifest([model('model.shop.orders', duration(14, 'day'))]),
      manifest([model('model.shop.orders', duration(10, 'day'))]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });

  it('reports a newly introduced shortfall with configuration evidence only', () => {
    const result = compare(
      manifest([model('model.shop.orders', duration(10, 'day'))]),
      manifest([model('model.shop.orders', duration(5, 'day'))]),
    );
    expect(result.findings).toEqual([
      {
        code: 'late-arrival-window-shortfall',
        model_id: 'model.shop.orders',
        event_time_column: 'occurred_at',
        required_minutes: 10080,
        configured_minutes: 7200,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/sql|lost.rows|execution/i);
  });

  it('keeps changed event-time columns and non-incremental models inconclusive', () => {
    const result = compare(
      manifest([
        model('model.shop.orders', duration(10, 'day')),
        model('model.shop.users', duration(2, 'day')),
      ]),
      manifest([
        model('model.shop.orders', duration(2, 'day'), { event_time_column: 'loaded_at' }),
        model('model.shop.users', duration(1, 'day'), { materialization: 'table' }),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map(({ code }) => code)).toEqual([
      'event-time-column-changed',
      'non-incremental-model',
    ]);
  });

  it('keeps calendar-relative or unresolved durations inconclusive', () => {
    const result = compare(
      manifest([
        model('model.shop.orders', duration(10, 'day')),
        model('model.shop.users', duration(2, 'day')),
      ]),
      manifest([
        model('model.shop.orders', duration(1, 'month')),
        model('model.shop.users', undefined),
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.diagnostics.map(({ reason }) => reason)).toEqual([
      'incomparable-duration',
      'missing-window',
    ]);
  });

  it('distinguishes incomplete inventories from clean complete comparisons', () => {
    const result = compare(
      manifest([model('model.shop.orders', duration(10, 'day'))], false),
      manifest([model('model.shop.orders', duration(10, 'day'))]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      { code: 'incomplete-inventory', side: 'base', evidenceLevel: 'model_inferred' },
    ]);
  });
});
