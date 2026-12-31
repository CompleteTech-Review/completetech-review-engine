import { describe, expect, it } from 'vitest';
import {
  compareAnalyticsPropertyRenameCollisions,
  type AnalyticsPropertyMapping,
} from '../src/analytics-property-rename-collision.js';

const mapping = (
  event: string,
  sourceProperty: string,
  destinationProperty: string,
): AnalyticsPropertyMapping => ({ event, sourceProperty, destinationProperty });
const emission = (event: string, path: string, line: number, properties: string[]) => ({
  event,
  path,
  line,
  properties,
});
const compare = (
  mappings: readonly AnalyticsPropertyMapping[],
  emissions: ReturnType<typeof emission>[],
  complete = true,
) => compareAnalyticsPropertyRenameCollisions({ mappings, emissions, complete });

describe('analytics property rename collisions', () => {
  it('keeps same-named properties from separate events independent', () => {
    const result = compare(
      [mapping('checkout', 'legacy_id', 'id'), mapping('refund', 'legacy_id', 'id')],
      [
        emission('checkout', 'src/checkout.ts', 8, ['legacy_id']),
        emission('refund', 'src/refund.ts', 9, ['legacy_id']),
      ],
    );
    expect(result).toMatchObject({ status: 'complete', collisions: [], diagnostics: [] });
  });

  it('does not report fields emitted at separate mutually exclusive call sites', () => {
    const result = compare(
      [
        mapping('checkout', 'legacy_user', 'user_id'),
        mapping('checkout', 'account_ref', 'user_id'),
      ],
      [
        emission('checkout', 'src/a.ts', 10, ['legacy_user']),
        emission('checkout', 'src/b.ts', 20, ['account_ref']),
      ],
    );
    expect(result.collisions).toEqual([]);
    expect(result.status).toBe('complete');
  });

  it('treats identity mappings and renames as explicit mappings and reports a proven merge once', () => {
    const result = compare(
      [mapping('checkout', 'user_id', 'user_id'), mapping('checkout', 'legacy_user', 'user_id')],
      [emission('checkout', 'src/checkout.ts', 42, ['legacy_user', 'user_id'])],
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      collisions: [
        {
          event: 'checkout',
          sourceProperties: ['legacy_user', 'user_id'],
          destinationProperty: 'user_id',
          path: 'src/checkout.ts',
          line: 42,
          evidenceLevel: 'model_inferred',
        },
      ],
      diagnostics: [],
    });
  });

  it('reports contradictory and missing mappings as incomplete inputs', () => {
    const conflicting = compare(
      [
        mapping('checkout', 'legacy_user', 'user_id'),
        mapping('checkout', 'legacy_user', 'account_id'),
      ],
      [emission('checkout', 'src/checkout.ts', 42, ['legacy_user'])],
    );
    expect(conflicting.status).toBe('inconclusive');
    expect(conflicting.collisions).toEqual([]);
    expect(conflicting.diagnostics).toContainEqual({
      code: 'conflicting-mapping',
      event: 'checkout',
      sourceProperty: 'legacy_user',
      evidenceLevel: 'model_inferred',
    });

    const missing = compare(
      [mapping('checkout', 'legacy_user', 'user_id')],
      [emission('checkout', 'src/checkout.ts', 42, ['legacy_user', 'account_ref'])],
    );
    expect(missing.status).toBe('inconclusive');
    expect(missing.diagnostics).toContainEqual({
      code: 'missing-mapping',
      event: 'checkout',
      sourceProperty: 'account_ref',
      path: 'src/checkout.ts',
      line: 42,
      evidenceLevel: 'model_inferred',
    });
  });

  it('distinguishes caller-declared incomplete inventories from a clean comparison', () => {
    const result = compare([], [], false);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      { code: 'incomplete-inputs', evidenceLevel: 'model_inferred' },
    ]);
  });
});
