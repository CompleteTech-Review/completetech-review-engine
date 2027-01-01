import { describe, expect, it } from 'vitest';
import {
  ANALYTICS_EVENT_NAME_COLLISION_VERSION,
  compareAnalyticsEventNameCollisions,
  type AnalyticsEventEmissionSite,
  type AnalyticsEventSiteCorrespondence,
} from '../src/analytics-event-name-collision.js';

const site = (
  eventId: string,
  namespace: string,
  eventName: string | null,
  path: string,
  line: number,
  dynamicName = false,
): AnalyticsEventEmissionSite => ({
  eventId,
  namespace,
  eventName,
  dynamicName,
  path,
  line,
});

const corr = (
  beforePath: string,
  beforeLine: number,
  afterPath: string,
  afterLine: number,
): AnalyticsEventSiteCorrespondence => ({
  before: { path: beforePath, line: beforeLine },
  after: { path: afterPath, line: afterLine },
});

describe('analytics event name collisions', () => {
  it('flags two-way convergence within the same namespace with correlated flow sites', () => {
    const result = compareAnalyticsEventNameCollisions({
      before: {
        complete: true,
        emissions: [
          site('evt_signup_start', 'web', 'signup_started', 'src/onboarding.ts', 12),
          site('evt_signup_done', 'web', 'signup_completed', 'src/checkout.ts', 44),
        ],
      },
      after: {
        complete: true,
        emissions: [
          site('evt_signup_start', 'web', 'signup', 'src/onboarding.ts', 15),
          site('evt_signup_done', 'web', 'signup', 'src/checkout.ts', 48),
        ],
      },
      siteCorrespondences: [
        corr('src/onboarding.ts', 12, 'src/onboarding.ts', 15),
        corr('src/checkout.ts', 44, 'src/checkout.ts', 48),
      ],
    });

    expect(result).toEqual({
      validatorVersion: ANALYTICS_EVENT_NAME_COLLISION_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      collisions: [
        {
          namespace: 'web',
          eventName: 'signup',
          eventIds: ['evt_signup_done', 'evt_signup_start'],
          flows: [
            {
              eventId: 'evt_signup_done',
              beforeEventName: 'signup_completed',
              before: { path: 'src/checkout.ts', line: 44 },
              after: { path: 'src/checkout.ts', line: 48 },
            },
            {
              eventId: 'evt_signup_start',
              beforeEventName: 'signup_started',
              before: { path: 'src/onboarding.ts', line: 12 },
              after: { path: 'src/onboarding.ts', line: 15 },
            },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
      diagnostics: [],
    });
  });

  it('keeps a harmless name swap between distinct events collision-free', () => {
    const result = compareAnalyticsEventNameCollisions({
      before: {
        complete: true,
        emissions: [
          site('evt_a', 'web', 'alpha', 'src/a.ts', 10),
          site('evt_b', 'web', 'beta', 'src/b.ts', 20),
        ],
      },
      after: {
        complete: true,
        emissions: [
          site('evt_a', 'web', 'beta', 'src/a.ts', 10),
          site('evt_b', 'web', 'alpha', 'src/b.ts', 20),
        ],
      },
      siteCorrespondences: [
        corr('src/a.ts', 10, 'src/a.ts', 10),
        corr('src/b.ts', 20, 'src/b.ts', 20),
      ],
    });

    expect(result).toMatchObject({ status: 'complete', collisions: [], diagnostics: [] });
  });

  it('does not flag reuse of a name when the previous emitter was removed', () => {
    const result = compareAnalyticsEventNameCollisions({
      before: {
        complete: true,
        emissions: [
          site('evt_legacy', 'web', 'checkout', 'src/legacy.ts', 5),
          site('evt_current', 'web', 'purchase', 'src/checkout.ts', 20),
        ],
      },
      after: {
        complete: true,
        emissions: [site('evt_current', 'web', 'checkout', 'src/checkout.ts', 20)],
      },
      siteCorrespondences: [corr('src/checkout.ts', 20, 'src/checkout.ts', 20)],
    });

    expect(result).toMatchObject({ status: 'complete', collisions: [], diagnostics: [] });
  });

  it('keeps identical event names in separate namespaces independent', () => {
    const result = compareAnalyticsEventNameCollisions({
      before: {
        complete: true,
        emissions: [
          site('evt_web_pay', 'web', 'paid', 'src/web.ts', 10),
          site('evt_ios_pay', 'ios', 'paid', 'src/ios.ts', 10),
        ],
      },
      after: {
        complete: true,
        emissions: [
          site('evt_web_pay', 'web', 'payment_done', 'src/web.ts', 10),
          site('evt_ios_pay', 'ios', 'payment_done', 'src/ios.ts', 10),
        ],
      },
      siteCorrespondences: [
        corr('src/web.ts', 10, 'src/web.ts', 10),
        corr('src/ios.ts', 10, 'src/ios.ts', 10),
      ],
    });

    expect(result).toMatchObject({ status: 'complete', collisions: [], diagnostics: [] });
  });

  it('produces identical deterministic output for shuffled inventories', () => {
    const beforeA = [
      site('evt_z', 'web', 'z_event', 'src/z.ts', 30),
      site('evt_a', 'web', 'a_event', 'src/a.ts', 10),
      site('evt_m', 'web', 'm_event', 'src/m.ts', 20),
    ];
    const afterA = [
      site('evt_m', 'web', 'combined', 'src/m.ts', 21),
      site('evt_z', 'web', 'combined', 'src/z.ts', 31),
      site('evt_a', 'web', 'combined', 'src/a.ts', 11),
    ];
    const corrA = [
      corr('src/z.ts', 30, 'src/z.ts', 31),
      corr('src/a.ts', 10, 'src/a.ts', 11),
      corr('src/m.ts', 20, 'src/m.ts', 21),
    ];

    const first = compareAnalyticsEventNameCollisions({
      before: { complete: true, emissions: beforeA },
      after: { complete: true, emissions: afterA },
      siteCorrespondences: corrA,
    });
    const second = compareAnalyticsEventNameCollisions({
      before: { complete: true, emissions: [...beforeA].reverse() },
      after: { complete: true, emissions: [afterA[2]!, afterA[0]!, afterA[1]!] },
      siteCorrespondences: [corrA[1]!, corrA[2]!, corrA[0]!],
    });

    expect(second).toEqual(first);
    expect(first.collisions[0]?.eventIds).toEqual(['evt_a', 'evt_m', 'evt_z']);
  });

  it('marks dynamic names, incomplete inventories, and ambiguous correspondences inconclusive', () => {
    const dynamic = compareAnalyticsEventNameCollisions({
      before: {
        complete: true,
        emissions: [site('evt_a', 'web', 'alpha', 'src/a.ts', 10)],
      },
      after: {
        complete: true,
        emissions: [site('evt_a', 'web', null, 'src/a.ts', 10, true)],
      },
      siteCorrespondences: [corr('src/a.ts', 10, 'src/a.ts', 10)],
    });
    expect(dynamic.status).toBe('inconclusive');
    expect(dynamic.collisions).toEqual([]);
    expect(dynamic.diagnostics).toContainEqual({
      code: 'dynamic-event-name',
      side: 'after',
      eventId: 'evt_a',
      namespace: 'web',
      path: 'src/a.ts',
      line: 10,
      evidenceLevel: 'model_inferred',
    });

    const incomplete = compareAnalyticsEventNameCollisions({
      before: { complete: false, emissions: [] },
      after: { complete: true, emissions: [] },
      siteCorrespondences: [],
    });
    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.diagnostics).toEqual([
      { code: 'incomplete-inputs', side: 'before', evidenceLevel: 'model_inferred' },
    ]);

    const ambiguous = compareAnalyticsEventNameCollisions({
      before: {
        complete: true,
        emissions: [
          site('evt_a', 'web', 'alpha', 'src/a.ts', 10),
          site('evt_b', 'web', 'beta', 'src/b.ts', 20),
        ],
      },
      after: {
        complete: true,
        emissions: [site('evt_a', 'web', 'combined', 'src/a.ts', 12)],
      },
      siteCorrespondences: [
        corr('src/a.ts', 10, 'src/a.ts', 12),
        corr('src/b.ts', 20, 'src/a.ts', 12),
      ],
    });
    expect(ambiguous.status).toBe('inconclusive');
    expect(ambiguous.collisions).toEqual([]);
    expect(ambiguous.diagnostics).toHaveLength(2);
    expect(ambiguous.diagnostics[0]).toMatchObject({
      code: 'ambiguous-site-correspondence',
      reason: 'non-unique-correspondence',
      evidenceLevel: 'model_inferred',
    });
  });

  it('rejects malformed paths, duplicate sites, and mismatched dynamic flags', () => {
    expect(() =>
      compareAnalyticsEventNameCollisions({
        before: {
          complete: true,
          emissions: [site('evt_a', 'web', 'alpha', '/abs/path.ts', 1)],
        },
        after: { complete: true, emissions: [] },
        siteCorrespondences: [],
      }),
    ).toThrow('invalid call-site path');

    expect(() =>
      compareAnalyticsEventNameCollisions({
        before: {
          complete: true,
          emissions: [
            site('evt_a', 'web', 'alpha', 'src/a.ts', 10),
            site('evt_a', 'web', 'alpha', 'src/a.ts', 10),
          ],
        },
        after: { complete: true, emissions: [] },
        siteCorrespondences: [],
      }),
    ).toThrow('duplicate event emission site');

    expect(() =>
      compareAnalyticsEventNameCollisions({
        before: {
          complete: true,
          emissions: [site('evt_a', 'web', 'alpha', 'src/a.ts', 10, true)],
        },
        after: { complete: true, emissions: [] },
        siteCorrespondences: [],
      }),
    ).toThrow('invalid dynamic event name');
  });
});
