import { describe, expect, it } from 'vitest';
import type {
  DashboardSessionResponse,
  DashboardSnapshotResponse,
  DashboardReviewsResponse,
} from '@ctr/core';
import {
  parseReviews,
  parseSession,
  parseSnapshot,
  remainingLifetime,
} from '../app/dashboard/[tenantId]/data';

const tenant = '10000000-0000-4000-8000-000000000001';
const now = 1_000_000;
const ready = {
  state: 'ready',
  observedAtMs: now - 1000,
  servedAtMs: now,
  expiresAtMs: now + 1000,
  repositories: [
    {
      repositoryId: '20000000-0000-4000-8000-000000000001',
      fullName: 'owner/repo',
    },
  ],
} satisfies DashboardSnapshotResponse;

describe('tenant dashboard response validation', () => {
  it('accepts a current snapshot including a verified empty list', () => {
    expect(parseSnapshot(ready, now)?.repositories).toHaveLength(1);
    expect(parseSnapshot({ ...ready, repositories: [] }, now)?.repositories).toEqual([]);
  });
  it('uses elapsed time from request start even when client and server clocks differ', () => {
    expect(parseSnapshot(ready, 12.25)?.deadline).toBe(1012.25);
    expect(parseSnapshot(ready, 9_000_000)?.deadline).toBe(9_001_000);
    expect(parseSnapshot(ready, NaN)).toBeNull();
  });
  it('expires after sleep even if the monotonic clock paused', () => {
    const snapshot = parseSnapshot(ready, 55, now + 90_000)!;
    expect(remainingLifetime(snapshot, 65, now + 90_010)).toBe(990);
    expect(remainingLifetime(snapshot, 65, now + 91_000)).toBe(0);
    expect(remainingLifetime(snapshot, 65, now + 391_000)).toBe(0);
  });
  it('never extends access on a backwards or invalid wall clock', () => {
    const snapshot = parseSnapshot(ready, 55, now - 90_000)!;
    expect(remainingLifetime(snapshot, 555, now - 120_000)).toBe(500);
    expect(remainingLifetime(snapshot, 1055, now - 120_000)).toBe(0);
    expect(remainingLifetime(snapshot, 55, NaN)).toBe(0);
    expect(parseSnapshot(ready, 55, NaN)).toBeNull();
  });
  it.each([
    { ...ready, servedAtMs: undefined },
    { ...ready, servedAtMs: now - 1001 },
    { ...ready, servedAtMs: now + 1000 },
    { ...ready, expiresAtMs: now },
    { ...ready, observedAtMs: now + 1 },
    { ...ready, expiresAtMs: now + 300_000 },
    { ...ready, expiresAtMs: NaN },
    { ...ready, state: 'unavailable', repositories: [] },
    {
      ...ready,
      repositories: [{ repositoryId: 'bad', fullName: 'owner/repo' }],
    },
    { ...ready, repositories: [ready.repositories[0], ready.repositories[0]] },
    {
      ...ready,
      repositories: [{ ...ready.repositories[0], fullName: 'owner/..' }],
    },
    {
      ...ready,
      repositories: [ready.repositories[0], { repositoryId: tenant, fullName: 'Owner/Repo' }],
    },
  ])('rejects stale or invalid snapshot %#', (snapshot) => {
    expect(parseSnapshot(snapshot, now)).toBeNull();
  });
  it('requires the requested tenant and a valid session identity', () => {
    const session = {
      tenantId: tenant,
      user: { id: '123', login: 'person' },
      csrf: 'a'.repeat(43),
    };
    expect(parseSession(session, tenant)).toEqual(session);
    expect(parseSession({ ...session, tenantId: 'other' }, tenant)).toBeNull();
    expect(parseSession({ ...session, csrf: '' }, tenant)).toBeNull();
    expect(parseSession({ ...session, csrf: 'mismatched-format' }, tenant)).toBeNull();
    expect(parseSession({ ...session, tenantId: 'other' }, 'other')).toBeNull();
  });
});

it('validates review routing without inventing missing metadata', () => {
  const review = {
    id: '30000000-0000-4000-8000-000000000001',
    headSha: 'a'.repeat(40),
    status: 'completed',
    decision: null,
  };
  const routing = {
    tableVersion: '1',
    selectedAgents: ['alpha'],
    mandatoryAgents: ['alpha'],
    depth: 1,
    justification: null,
  };
  expect(parseReviews({ reviews: [review] })?.[0]?.routing).toBeUndefined();
  expect(parseReviews({ reviews: [{ ...review, routing: null }] })?.[0]?.routing).toBeNull();
  for (const extra of [
    { risk: ['low'] },
    { fusionGroups: [['unknown', 'alpha']] },
    { risk: 'urgent' },
    { fusionGroups: [['alpha']] },
  ]) {
    expect(
      parseReviews({ reviews: [{ ...review, routing: { ...routing, ...extra } }] }),
    ).toBeNull();
  }
  expect(parseReviews({ reviews: [{ ...review, headSha: 'b'.repeat(41) }] })).toBeNull();
  expect(parseReviews({ reviews: [{ ...review, routing }] })?.[0]?.routing).toEqual(routing);
  expect(
    parseReviews({
      reviews: [{ ...review, routing: { ...routing, mandatoryAgents: ['other'] } }],
    }),
  ).toBeNull();
  expect(
    parseReviews({
      reviews: [{ ...review, routing: { ...routing, tiers: { other: 'high' } } }],
    }),
  ).toBeNull();
  expect(
    parseReviews({
      reviews: [{ ...review, routing: { ...routing, depth: -1 } }],
    }),
  ).toBeNull();
  const selectedAgents = Array.from({ length: 101 }, (_, i) => 'agent-' + i);
  const wide = {
    ...routing,
    selectedAgents,
    mandatoryAgents: [],
    policy: 'x'.repeat(4097),
    tiers: Object.fromEntries(selectedAgents.map((a) => [a, 'standard'])),
  };
  expect(parseReviews({ reviews: [{ ...review, routing: wide }] })?.[0]?.routing).toEqual(wide);
  for (const extra of [{ policy: 'x'.repeat(65536) }, { justification: 'é'.repeat(2049) }]) {
    expect(
      parseReviews({ reviews: [{ ...review, routing: { ...routing, ...extra } }] }),
    ).toBeNull();
  }
  expect(parseReviews({ reviews: [review, review] })).toBeNull();
});

it('accepts responses shaped by the shared dashboard contract', () => {
  const session = {
    tenantId: tenant,
    user: { id: '123', login: 'person' },
    csrf: 'a'.repeat(43),
  } satisfies DashboardSessionResponse;
  const reviews = {
    reviews: [
      {
        id: '30000000-0000-4000-8000-000000000001',
        headSha: 'a'.repeat(40),
        status: 'completed',
        decision: null,
      },
    ],
  } satisfies DashboardReviewsResponse;
  expect(parseSession(session, tenant)).toEqual(session);
  expect(parseSnapshot(ready, now)?.repositories).toEqual(ready.repositories);
  expect(parseReviews(reviews)).toEqual(reviews.reviews);
});
