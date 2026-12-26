import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { FIXTURE_SCENARIOS, FIXTURE_TIMELINE } from '@ctr/db/billing-fixtures';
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
      expect(html).toContain('<section aria-label="Active entitlements">');
      expect(html).toContain('<h2>Active entitlements</h2>');
      for (const grant of scenario.entitlements) {
        expect(html).toContain(`<dt>${grant.key}</dt><dd>${grant.value}</dd>`);
      }
      expect(html).toContain(
        'These values are informational and do not by themselves grant review access.',
      );
      expect(html).not.toMatch(/<form|<input|checkout|card details/i);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('describes the empty state as having no active entitlements', () => {
    const html = renderToStaticMarkup(
      <NoPaymentGrants grants={[]} asOf={new Date(FIXTURE_TIMELINE.asOf)} />,
    );
    expect(html).toContain('No active entitlements to display.');
  });

  it('shows the local developer mock entitlement as informational', () => {
    const scenario = FIXTURE_SCENARIOS.find((item) => item.key === 'developer');
    if (!scenario) throw new Error('missing developer scenario');
    const html = renderToStaticMarkup(
      <NoPaymentGrants grants={scenario.entitlements} asOf={new Date(FIXTURE_TIMELINE.asOf)} />,
    );
    expect(html).toContain('<dt>ctr_developer_mock_review</dt><dd>100</dd>');
    expect(html).toContain(
      'These values are informational and do not by themselves grant review access.',
    );
  });

  it('requires valid calendar timestamps with explicit offsets for both bounds', () => {
    const grant = {
      key: 'units',
      value: 3,
      effectiveFrom: '2024-02-29T00:00:00Z',
      effectiveTo: null,
    };
    const at = new Date('2026-03-02T00:00:00Z');
    for (const invalid of [
      '2026-02-30T00:00:00Z',
      '2026-03-02T00:00:00',
      '2025-02-29T00:00:00Z',
      '2026-01-01T24:00:00Z',
      '2026-01-01T00:00:00+24:00',
    ]) {
      expect(noPaymentGrants([{ ...grant, effectiveFrom: invalid }], at)).toEqual([]);
      expect(noPaymentGrants([{ ...grant, effectiveTo: invalid }], at)).toEqual([]);
    }
    const offset = {
      ...grant,
      effectiveFrom: '2026-03-02T01:00:00+01:00',
      effectiveTo: '2026-03-01T20:00:01-04:00',
    };
    expect(noPaymentGrants([offset], at)).toEqual([offset]);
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

  it('compares sub-millisecond bounds without truncating them', () => {
    const at = new Date('2026-03-02T00:00:00.000Z');
    const grant = {
      key: 'units',
      value: 3,
      effectiveFrom: '2026-01-01T00:00:00Z',
      effectiveTo: null,
    };
    const startsLater = { ...grant, effectiveFrom: '2026-03-02T01:00:00.000001+01:00' };
    const endsLater = { ...grant, effectiveTo: '2026-03-01T20:00:00.00000001-04:00' };
    const startsExactly = { ...grant, effectiveFrom: '2026-03-02T00:00:00.000000Z' };
    const endsExactly = { ...grant, effectiveTo: '2026-03-02T00:00:00.000000Z' };
    expect(noPaymentGrants([startsLater, endsLater, startsExactly, endsExactly], at)).toEqual([
      endsLater,
      startsExactly,
    ]);
    expect(noPaymentGrants([startsLater, endsLater], new Date(at.getTime() + 1))).toEqual([
      startsLater,
    ]);
  });
});
