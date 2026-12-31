import { randomUUID } from 'node:crypto';
import { parseConfig } from '@ctr/config';
import { calculateSnapshotReviewUnitsV1 } from '@ctr/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type BuildAppOptions } from '../src/app.js';
import type { VerifiedPrincipal } from '../src/authorization.js';
import type { ReviewQuotePorts } from '../src/review-quote-route.js';

const config = parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' });
const tenantId = randomUUID();
const actor = { type: 'user', id: 'reviewer' } as const;
const payload = { repositoryId: randomUUID(), headSha: 'a'.repeat(40), preset: 'sample' };
const target = { tenantId, actor, ...payload };
const snapshotId = randomUUID();
const headers = { 'x-tenant-id': tenantId, 'x-csrf': 'synthetic' };
const post = { method: 'POST', url: '/review-runs/quote', headers, payload } as const;
const money = { expectedCostMicros: 123, currency: 'USD' };
const apps: ReturnType<typeof buildApp>[] = [];

function open(options: BuildAppOptions) {
  const app = buildApp(options);
  apps.push(app);
  return app;
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function setup() {
  const audit = { writeTenant: vi.fn(), writeSecurity: vi.fn() };
  const resolve = vi.fn<() => Promise<VerifiedPrincipal | null>>().mockResolvedValue({
    tenantId,
    actor,
    actions: ['session'],
  });
  const inputs = {
    ...target,
    snapshotId,
    currentHeadSha: payload.headSha,
    presetDepthFactor: 2,
    files: [
      { additions: 7, deletions: 1 },
      { additions: 0, deletions: 2 },
    ],
  };
  const authorize = vi.fn<ReviewQuotePorts['authorize']>(
    async (request, subject) =>
      request.headers['x-csrf'] === 'synthetic' &&
      subject.actor.id === actor.id &&
      subject.actor.type === actor.type &&
      subject.tenantId === tenantId &&
      subject.repositoryId === payload.repositoryId &&
      subject.headSha === payload.headSha &&
      subject.preset === payload.preset,
  );
  const resolveInputs = vi.fn<ReviewQuotePorts['resolveInputs']>().mockResolvedValue(inputs);
  const estimate = vi.fn<ReviewQuotePorts['estimate']>(async (quote) => ({
    ...quote,
    ...money,
    internal: 'private details',
  }));
  const reviewQuote = { authorize, resolveInputs, estimate };
  const app = open({ config, authorization: { audit, resolve }, reviewQuote });
  return { app, audit, resolve, inputs, authorize, resolveInputs, estimate, reviewQuote };
}

describe('POST /review-runs/quote', () => {
  it('is absent by default and cannot be configured in isolated SQLite mode', async () => {
    expect((await open({ config }).inject(post)).statusCode).toBe(404);
    const dev = {
      config: parseConfig({ NODE_ENV: 'development', HOST: '127.0.0.1', LOG_LEVEL: 'silent' }),
      sqliteDevelopment: { databasePath: ':memory:' },
    };
    expect((await open(dev).inject(post)).statusCode).toBe(404);
    const { reviewQuote } = setup();
    expect(() => open({ ...dev, reviewQuote })).toThrow(/isolated development/);
  });

  it('requires configured session authorization before reading the snapshot', async () => {
    const { reviewQuote, authorize, resolveInputs } = setup();
    expect((await open({ config, reviewQuote }).inject(post)).statusCode).toBe(503);
    expect(authorize).not.toHaveBeenCalled();
    expect(resolveInputs).not.toHaveBeenCalled();
  });

  it('quotes the same mixed counts and factor as offline admission after the session audit', async () => {
    const h = setup();
    const response = await h.app.inject(post);
    const calculation = calculateSnapshotReviewUnitsV1(h.inputs.files, 2);
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ ...payload, snapshotId, ...calculation, ...money });
    expect(calculation).toEqual({
      formulaVersion: 1,
      additions: 7,
      deletions: 3,
      presetDepthFactor: 2,
      reviewUnits: 20,
    });
    expect(h.audit.writeTenant).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId, actor, action: 'session', outcome: 'allow' }),
      expect.any(AbortSignal),
    );
    expect(h.audit.writeTenant).toHaveBeenCalledBefore(h.authorize);
    expect(h.authorize).toHaveBeenCalledWith(expect.anything(), target);
    expect(h.resolveInputs).toHaveBeenCalledWith(target, expect.any(AbortSignal));
    expect(h.estimate).toHaveBeenCalledExactlyOnceWith(
      { ...target, snapshotId, ...calculation },
      expect.any(AbortSignal),
    );
    const [quote] = h.estimate.mock.calls[0]!;
    expect(Object.isFrozen(quote) && Object.isFrozen(quote.actor)).toBe(true);
  });

  it('uses an explicit zero estimate for an empty diff', async () => {
    const h = setup();
    h.inputs.files = [];
    h.estimate.mockImplementation(async (quote) => ({ ...quote, ...money, expectedCostMicros: 0 }));
    const response = await h.app.inject(post);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      ...payload,
      snapshotId,
      ...calculateSnapshotReviewUnitsV1([], 2),
      ...money,
      expectedCostMicros: 0,
    });
  });

  it('stops on missing identity, foreign tenant, missing session grant or failed audit', async () => {
    const h = setup();
    h.resolve
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ tenantId: randomUUID(), actor, actions: ['session'] })
      .mockResolvedValueOnce({ tenantId, actor, actions: ['review_read'] });
    for (let i = 0; i < 3; i++) expect((await h.app.inject(post)).statusCode).toBe(403);
    h.audit.writeTenant.mockRejectedValueOnce(new Error('private details'));
    expect((await h.app.inject(post)).statusCode).toBe(503);
    expect(h.authorize).not.toHaveBeenCalled();
    expect(h.resolveInputs).not.toHaveBeenCalled();
    expect(h.estimate).not.toHaveBeenCalled();
  });

  it('requires explicit permission for this actor, repository, head, preset and CSRF', async () => {
    const h = setup();
    h.resolve.mockResolvedValueOnce({
      tenantId,
      actor: { ...actor, id: 'other' },
      actions: ['session'],
    });
    for (const attempt of [
      post,
      { ...post, headers: { 'x-tenant-id': tenantId } },
      ...[{ repositoryId: randomUUID() }, { headSha: 'b'.repeat(40) }, { preset: 'other' }].map(
        (change) => ({ ...post, payload: { ...payload, ...change } }),
      ),
    ]) {
      expect((await h.app.inject(attempt)).statusCode).toBe(403);
    }
    expect(h.resolveInputs).not.toHaveBeenCalled();
    expect(h.estimate).not.toHaveBeenCalled();
  });

  it('accepts only the three selectors and refuses client statistics or identity claims', async () => {
    const h = setup();
    for (const change of [
      { repositoryId: 'invalid' },
      { headSha: 'abc' },
      { preset: '' },
      { preset: 'bad key' },
      { preset: ['sample'] },
      { tenantId },
      { actor },
      { snapshotId },
      { files: [] },
      { additions: 5 },
      { deletions: 4 },
      { presetDepthFactor: 3 },
      { reviewUnits: 1 },
      { expectedCostMicros: 0 },
    ]) {
      expect((await h.app.inject({ ...post, payload: { ...payload, ...change } })).statusCode).toBe(
        400,
      );
    }
    for (const body of [{}, [], { repositoryId: payload.repositoryId, headSha: payload.headSha }]) {
      expect((await h.app.inject({ ...post, payload: body })).statusCode).toBe(400);
    }
    expect((await h.app.inject({ ...post, url: post.url + '?additions=1' })).statusCode).toBe(400);
    expect(h.authorize).not.toHaveBeenCalled();
    expect(h.resolveInputs).not.toHaveBeenCalled();
    expect(h.estimate).not.toHaveBeenCalled();
  });

  it('sanitizes malformed or oversized JSON before calling any quote port', async () => {
    const h = setup();
    for (const body of [
      '{"private details":',
      JSON.stringify({ ...payload, preset: 'a'.repeat(1024) }),
    ]) {
      const response = await h.app.inject({
        ...post,
        headers: { ...headers, 'content-type': 'application/json' },
        payload: body,
      });
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: 'invalid_request' });
    }
    expect(h.authorize).not.toHaveBeenCalled();
    expect(h.resolveInputs).not.toHaveBeenCalled();
    expect(h.estimate).not.toHaveBeenCalled();
  });

  it('rejects unbound inputs, absent data and stale heads before estimating', async () => {
    const h = setup();
    for (const change of [
      { tenantId: randomUUID() },
      { repositoryId: randomUUID() },
      { actor: { ...actor, id: 'other' } },
      { actor: { ...actor, type: 'system' as const } },
      { headSha: 'b'.repeat(40) },
      { preset: 'other' },
      { snapshotId: '' },
    ]) {
      h.resolveInputs.mockResolvedValueOnce({ ...h.inputs, ...change });
      expect((await h.app.inject(post)).statusCode).toBe(503);
    }
    h.resolveInputs.mockResolvedValueOnce(null);
    expect((await h.app.inject(post)).statusCode).toBe(503);
    h.inputs.currentHeadSha = 'b'.repeat(40);
    expect((await h.app.inject(post)).statusCode).toBe(409);
    expect(h.estimate).not.toHaveBeenCalled();
  });

  it('refuses invalid factors, invalid counts and arithmetic overflow before estimation', async () => {
    const h = setup();
    for (const change of [
      { presetDepthFactor: 0 },
      { presetDepthFactor: 1.5 },
      { files: [{ additions: 0, deletions: -1 }] },
      { files: [{ additions: Number.MAX_SAFE_INTEGER, deletions: 0 }] },
      { files: [{ additions: 1, deletions: Number.MAX_SAFE_INTEGER }] },
    ]) {
      h.resolveInputs.mockResolvedValueOnce({ ...h.inputs, ...change });
      expect((await h.app.inject(post)).statusCode).toBe(503);
    }
    expect(h.estimate).not.toHaveBeenCalled();
  });

  it('rejects absent, malformed, unsafe and mismatched estimates without exposing details', async () => {
    const h = setup();
    h.estimate.mockResolvedValueOnce(null);
    expect((await h.app.inject(post)).statusCode).toBe(503);
    for (const change of [
      ...[-1, -0, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1].map((expectedCostMicros) => ({
        expectedCostMicros,
      })),
      { currency: 'private details' },
      { tenantId: randomUUID() },
      { repositoryId: randomUUID() },
      { headSha: 'b'.repeat(40) },
      { preset: 'other' },
      { actor: { ...actor, id: 'other' } },
      { snapshotId: randomUUID() },
      { additions: 8, deletions: 2 },
      { reviewUnits: 999 },
    ]) {
      h.estimate.mockImplementationOnce(async (quote) => ({ ...quote, ...money, ...change }));
      const response = await h.app.inject(post);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: 'quote_unavailable' });
    }
  });

  it('fails closed on each port failure', async () => {
    for (const name of ['authorize', 'resolveInputs', 'estimate'] as const) {
      const h = setup();
      h[name].mockRejectedValueOnce(new Error('private details'));
      const response = await h.app.inject(post);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({ error: 'quote_unavailable' });
      if (name !== 'estimate') expect(h.estimate).not.toHaveBeenCalled();
    }
  });

  it('withholds a valid estimate if the final snapshot read fails', async () => {
    const h = setup();
    h.resolveInputs.mockResolvedValueOnce(h.inputs).mockResolvedValueOnce(null);
    const response = await h.app.inject(post);
    expect(h.estimate).toHaveBeenCalledOnce();
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'quote_unavailable' });
  });

  it('keeps a pending estimate isolated from a newer request', async () => {
    const h = setup();
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    h.estimate.mockImplementationOnce(async (quote) => {
      await waiting;
      return { ...quote, ...money };
    });
    const pending = h.app.inject(post);
    try {
      await vi.waitFor(() => expect(h.estimate).toHaveBeenCalledOnce());
      h.inputs.snapshotId = randomUUID();
      h.inputs.files = [];
      const next = await h.app.inject(post);
      expect(next.statusCode).toBe(200);
      expect(next.json()).toMatchObject({ snapshotId: h.inputs.snapshotId, reviewUnits: 0 });
    } finally {
      release();
    }
    expect((await pending).statusCode).toBe(409);
  });

  it('withholds a quote when permission is revoked during estimation', async () => {
    const h = setup();
    h.estimate.mockImplementationOnce(async (quote) => {
      h.authorize.mockResolvedValue(false);
      return { ...quote, ...money };
    });
    expect((await h.app.inject(post)).statusCode).toBe(403);
  });

  it.each([
    { currentHeadSha: 'b'.repeat(40) },
    { snapshotId: randomUUID() },
    { files: [{ additions: 6, deletions: 4 }] },
    { presetDepthFactor: 3 },
  ])('detects drift during estimation even with a reused input object %o', async (change) => {
    const h = setup();
    h.estimate.mockImplementationOnce(async (quote) => {
      Object.assign(h.inputs, change);
      return { ...quote, ...money };
    });
    const response = await h.app.inject(post);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ error: 'quote_stale' });
  });
});
