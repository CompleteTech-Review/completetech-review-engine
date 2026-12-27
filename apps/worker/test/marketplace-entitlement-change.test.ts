import { describe, expect, it } from 'vitest';
import {
  projectMarketplaceEntitlementChange,
  type ProjectionInput,
} from '../src/marketplace-entitlement-change.js';

const start = Date.parse('2030-01-01T00:00:00Z');
const boundary = Date.parse('2030-02-01T00:00:00Z');
const base = (): ProjectionInput & {
  observation: Extract<ProjectionInput['observation'], { action: 'pending_change' }>;
} => ({
  observation: {
    action: 'pending_change',
    deliveryId: 'delivery-1',
    subscriptionId: 'subscription-1',
    effectiveAt: boundary,
    planId: 'synthetic-basic',
    changeId: 'schedule-1',
  },
  subscriptionId: 'subscription-1',
  appliedDeliveryIds: [],
  planMappings: { 'synthetic-basic': 'basic', 'synthetic-premium': 'premium' },
  current: { plan: 'premium', effectiveFrom: start },
  pending: null,
});

describe('Marketplace entitlement projection', () => {
  it('proposes a purchase and an effective-dated change with mapped plans', () => {
    const input = base();
    expect(
      projectMarketplaceEntitlementChange({
        ...input,
        current: null,
        observation: {
          action: 'purchased',
          deliveryId: 'p',
          subscriptionId: input.subscriptionId,
          effectiveAt: start,
          planId: 'synthetic-premium',
        },
      }),
    ).toEqual({
      kind: 'change',
      deliveryId: 'p',
      subscriptionId: input.subscriptionId,
      operation: { kind: 'set', effectiveAt: start, plan: 'premium' },
    });
    expect(
      projectMarketplaceEntitlementChange({
        ...input,
        observation: {
          action: 'changed',
          deliveryId: 'c',
          subscriptionId: input.subscriptionId,
          effectiveAt: boundary,
          planId: 'synthetic-basic',
        },
      }),
    ).toEqual({
      kind: 'change',
      deliveryId: 'c',
      subscriptionId: input.subscriptionId,
      operation: { kind: 'set', effectiveAt: boundary, plan: 'basic' },
    });
  });
  it('ends entitlement at the supplied cancellation time', () => {
    const input = base();
    expect(
      projectMarketplaceEntitlementChange({
        ...input,
        observation: {
          action: 'cancelled',
          deliveryId: 'c',
          subscriptionId: input.subscriptionId,
          effectiveAt: boundary,
        },
      }),
    ).toEqual({
      kind: 'change',
      deliveryId: 'c',
      subscriptionId: input.subscriptionId,
      operation: { kind: 'end', effectiveAt: boundary },
    });
  });
  it('schedules a downgrade without changing the current entitlement before the boundary', () => {
    const input = base();
    const original = structuredClone(input);
    expect(projectMarketplaceEntitlementChange(input)).toEqual({
      kind: 'change',
      deliveryId: 'delivery-1',
      subscriptionId: input.subscriptionId,
      operation: {
        kind: 'schedule',
        changeId: 'schedule-1',
        effectiveAt: boundary,
        plan: 'basic',
        current: { plan: 'premium', effectiveFrom: start },
      },
    });
    expect(input).toEqual(original);
  });
  it('removes only a matching pending schedule', () => {
    const input = base();
    const pending = { changeId: 'schedule-1', effectiveAt: boundary, plan: 'basic' };
    const observation = {
      action: 'pending_change_cancelled' as const,
      deliveryId: 'd',
      subscriptionId: input.subscriptionId,
      changeId: 'schedule-1',
    };
    expect(projectMarketplaceEntitlementChange({ ...input, pending, observation })).toEqual({
      kind: 'change',
      deliveryId: 'd',
      subscriptionId: input.subscriptionId,
      operation: { kind: 'cancel_schedule', changeId: 'schedule-1' },
    });
    expect(() =>
      projectMarketplaceEntitlementChange({
        ...input,
        pending,
        observation: { ...observation, changeId: 'other' },
      }),
    ).toThrow();
    expect(() => projectMarketplaceEntitlementChange({ ...input, observation })).toThrow();
  });
  it('returns a replay without proposing another change', () => {
    const input = base();
    expect(
      projectMarketplaceEntitlementChange({ ...input, appliedDeliveryIds: ['delivery-1'] }),
    ).toEqual({ kind: 'replay', deliveryId: 'delivery-1', subscriptionId: input.subscriptionId });
  });
  describe.each(['purchased', 'changed', 'cancelled', 'pending_change'] as const)(
    '%s effective time',
    (action) => {
      const withTime = (effectiveAt: unknown, omit = false): ProjectionInput => {
        const input = base();
        const observation: Record<string, unknown> = { ...input.observation, action };
        if (omit) delete observation.effectiveAt;
        else observation.effectiveAt = effectiveAt;
        return { ...input, observation: observation as ProjectionInput['observation'] };
      };

      it.each([
        ['missing', undefined, true],
        ['undefined', undefined, false],
        ['fractional', 1.5, false],
        ['unsafe positive', Number.MAX_SAFE_INTEGER + 1, false],
        ['unsafe negative', Number.MIN_SAFE_INTEGER - 1, false],
        ['NaN', NaN, false],
        ['infinite', Infinity, false],
      ])('rejects %s without changing the input', (_label, value, omit) => {
        const input = withTime(value, omit);
        const original = structuredClone(input);
        expect(() => projectMarketplaceEntitlementChange(input)).toThrow('Invalid effective time');
        expect(input).toEqual(original);
      });

      it('accepts safe integer boundary times subject to the pending interval', () => {
        for (const time of [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]) {
          const input = withTime(time);
          if (action === 'pending_change' && time === Number.MIN_SAFE_INTEGER) {
            expect(() => projectMarketplaceEntitlementChange(input)).toThrow(
              'Invalid pending change',
            );
            continue;
          }
          const adjusted = {
            ...input,
            current: { plan: 'premium', effectiveFrom: Number.MIN_SAFE_INTEGER },
          };
          const result = projectMarketplaceEntitlementChange(adjusted);
          expect(result.kind).toBe('change');
          if (result.kind === 'change')
            expect(result.operation).toHaveProperty('effectiveAt', time);
        }
      });

      it('returns a replay without an operation when the time is missing', () => {
        const input = withTime(undefined, true);
        expect(
          projectMarketplaceEntitlementChange({ ...input, appliedDeliveryIds: ['delivery-1'] }),
        ).toEqual({
          kind: 'replay',
          deliveryId: 'delivery-1',
          subscriptionId: input.subscriptionId,
        });
      });
    },
  );
  it('rejects mismatched subscriptions, missing mappings, and invalid schedule data', () => {
    const input = base();
    expect(() =>
      projectMarketplaceEntitlementChange({ ...input, subscriptionId: 'other' }),
    ).toThrow();
    expect(() => projectMarketplaceEntitlementChange({ ...input, planMappings: {} })).toThrow();
    expect(() => projectMarketplaceEntitlementChange({ ...input, current: null })).toThrow();
    expect(() =>
      projectMarketplaceEntitlementChange({
        ...input,
        observation: { ...input.observation, effectiveAt: start },
      }),
    ).toThrow();
    expect(() =>
      projectMarketplaceEntitlementChange({
        ...input,
        observation: { ...input.observation, effectiveAt: NaN },
      }),
    ).toThrow();
  });
});
