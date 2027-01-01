import { describe, expect, it } from 'vitest';
import { compareDbtSourceFreshnessOrder } from '../src/dbt-source-freshness-order.js';

const t = (count: number, period: 'minute' | 'hour' | 'day') => ({ count, period });
const source = (unique_id: string, warn_after: unknown, error_after: unknown, extra = {}) => ({
  unique_id,
  freshness: { warn_after, error_after },
  ...extra,
});
const manifest = (sources: unknown[]) => ({ sources });
const compare = (base: unknown, head: unknown) =>
  compareDbtSourceFreshnessOrder({ base: base as never, head: head as never });

describe('dbt source freshness order comparison', () => {
  it('reports newly collapsed windows when either threshold change makes them equal', () => {
    const result = compare(
      manifest([
        source('source.pkg.raw.warning_moves', t(1, 'hour'), t(2, 'hour')),
        source('source.pkg.raw.error_moves', t(1, 'hour'), t(2, 'hour')),
      ]),
      manifest([
        source('source.pkg.raw.warning_moves', t(120, 'minute'), t(2, 'hour')),
        source('source.pkg.raw.error_moves', t(1, 'hour'), t(60, 'minute')),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'warning-window-collapsed',
        source_id: 'source.pkg.raw.error_moves',
        base_warn_minutes: 60,
        base_error_minutes: 120,
        head_warn_minutes: 60,
        head_error_minutes: 60,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'warning-window-collapsed',
        source_id: 'source.pkg.raw.warning_moves',
        base_warn_minutes: 60,
        base_error_minutes: 120,
        head_warn_minutes: 120,
        head_error_minutes: 120,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports newly reversed windows separately from equal thresholds and normalizes equivalent units', () => {
    const result = compare(
      manifest([
        source('source.pkg.raw.reverse', t(1, 'hour'), t(2, 'hour')),
        source('source.pkg.raw.equal', t(2, 'hour'), t(2, 'hour')),
      ]),
      manifest([
        source('source.pkg.raw.reverse', t(3, 'hour'), t(120, 'minute')),
        source('source.pkg.raw.equal', t(24, 'hour'), t(1, 'day')),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'warning-window-reversed',
        source_id: 'source.pkg.raw.reverse',
        base_warn_minutes: 60,
        base_error_minutes: 120,
        head_warn_minutes: 180,
        head_error_minutes: 120,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('does not report a window that was already collapsed or reversed', () => {
    const result = compare(
      manifest([
        source('source.pkg.raw.collapsed', t(2, 'hour'), t(2, 'hour')),
        source('source.pkg.raw.reversed', t(3, 'hour'), t(2, 'hour')),
      ]),
      manifest([
        source('source.pkg.raw.collapsed', t(2, 'hour'), t(2, 'hour')),
        source('source.pkg.raw.reversed', t(4, 'hour'), t(2, 'hour')),
      ]),
    );
    expect(result.findings).toEqual([]);
  });

  it('matches fully qualified identities across packages and diagnoses missing or unresolved effective settings', () => {
    const result = compare(
      manifest([
        source('source.alpha.raw.orders', t(1, 'hour'), t(2, 'hour')),
        source('source.beta.raw.orders', t(1, 'hour'), t(2, 'hour')),
        source('source.alpha.raw.missing', t(1, 'hour'), t(2, 'hour')),
        source('source.alpha.raw.ambiguous', t(1, 'hour'), t(2, 'hour')),
      ]),
      manifest([
        source('source.alpha.raw.orders', t(1, 'hour'), t(2, 'hour')),
        source('source.beta.raw.orders', t(3, 'hour'), t(2, 'hour')),
        { unique_id: 'source.alpha.raw.missing', freshness: { warn_after: t(3, 'hour') } },
        source('source.alpha.raw.ambiguous', t(1, 'hour'), t(2, 'hour'), {
          freshness_resolved: false,
        }),
      ]),
    );
    expect(result.findings).toEqual([
      {
        code: 'warning-window-reversed',
        source_id: 'source.beta.raw.orders',
        base_warn_minutes: 60,
        base_error_minutes: 120,
        head_warn_minutes: 180,
        head_error_minutes: 120,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.diagnostics).toEqual([
      {
        code: 'unavailable-effective-freshness',
        source_id: 'source.alpha.raw.ambiguous',
        side: 'head',
        reason: 'unresolved-freshness',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'unavailable-effective-freshness',
        source_id: 'source.alpha.raw.missing',
        side: 'head',
        field: 'error_after',
        reason: 'missing-effective-threshold',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('rejects unsupported periods and duplicate qualified IDs', () => {
    expect(() =>
      compare(
        manifest([source('source.pkg.raw.orders', t(1, 'week' as never), t(2, 'hour'))]),
        manifest([]),
      ),
    ).toThrow('unsupported period');
    expect(() =>
      compare(
        manifest([
          source('source.pkg.raw.orders', t(1, 'hour'), t(2, 'hour')),
          source('source.pkg.raw.orders', t(2, 'hour'), t(3, 'hour')),
        ]),
        manifest([]),
      ),
    ).toThrow('duplicate dbt source unique_id');
  });
});
