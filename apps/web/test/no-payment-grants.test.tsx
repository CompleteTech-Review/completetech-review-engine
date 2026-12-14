import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  FIXTURE_SCENARIOS,
  FIXTURE_TIMELINE,
} from '../../../packages/db/src/fixtures/billing-scenarios';
import { NoPaymentGrants, noPaymentGrants } from '../app/_components/no-payment-grants';

describe('no-payment grant presentation', () => {
  it('shows the seeded free scenario at its reference instant without a payment request', () => {
    const scenario = FIXTURE_SCENARIOS.find((item) => item.key === 'free');
    if (!scenario) throw new Error('missing free scenario');
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    try {
      const html = renderToStaticMarkup(
        <NoPaymentGrants grants={scenario.entitlements} asOf={new Date(FIXTURE_TIMELINE.asOf)} />,
      );
      for (const grant of scenario.entitlements) {
        expect(html).toContain(grant.key);
        expect(html).toContain(String(grant.value));
      }
      expect(html).toContain('review admission does not yet enforce them');
      expect(html).not.toMatch(/<form|<input|checkout|card details/i);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('uses half-open effective intervals and excludes invalid values', () => {
    const grant = {
      key: 'units',
      value: 3,
      effectiveFrom: '2026-01-01T00:00:00Z',
      effectiveTo: '2026-02-01T00:00:00Z',
    };
    expect(noPaymentGrants([grant], new Date(grant.effectiveFrom))).toEqual([grant]);
    expect(noPaymentGrants([grant], new Date(grant.effectiveTo))).toEqual([]);
    expect(
      noPaymentGrants(
        [
          { ...grant, effectiveTo: 'invalid' },
          { ...grant, value: NaN },
        ],
        new Date(grant.effectiveFrom),
      ),
    ).toEqual([]);
    expect(noPaymentGrants([grant], new Date('invalid'))).toEqual([]);
  });
});
