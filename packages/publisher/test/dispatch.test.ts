import { describe, expect, it, vi } from 'vitest';
import type { CheckClaim, CheckPublicationResult } from '@ctr/db';
import { CheckClientError, type CheckClient, type CheckMetadata } from '@ctr/github-app';
import {
  createCheckDispatcher,
  validateCheckPayload,
  type CheckPublicationStore,
} from '../src/dispatch.js';

const head = 'a'.repeat(40);
const options = {
  tenantId: '10000000-0000-0000-0000-000000000001',
  runId: '10000000-0000-0000-0000-000000000002',
  detailsUrl: 'https://dashboard.example/runs/test',
};
function setup(permitsCreate = true) {
  const payload = {
    name: 'CompleteTech Review' as const,
    head_sha: head,
    status: 'completed' as const,
    conclusion: 'failure' as const,
    external_id: 'ctr-check:run:9',
    details_url: options.detailsUrl,
    output: {
      title: 'Review failed',
      summary: 'Required work did not complete.',
      text: 'No passing review is claimed.',
    },
  };
  const claim: CheckClaim = {
    publicationId: '10000000-0000-0000-0000-000000000003',
    tenantId: options.tenantId,
    runId: options.runId,
    phase: 'sending',
    remoteId: null,
    remoteUrl: null,
    payload,
    externalId: payload.external_id,
    binding: {
      app: 'review',
      appId: 9,
      installationId: 10,
      repositoryId: 11,
      owner: 'example',
      repo: 'project',
      pullRequestNumber: 12,
      headSha: head,
    },
    leaseOwner: '10000000-0000-0000-0000-000000000004',
    epoch: '9007199254740993',
    permitsCreate,
    authorityValid: true,
  };
  const remote: CheckMetadata = {
    id: 13,
    appId: 9,
    externalId: payload.external_id,
    headSha: head,
    name: payload.name,
    status: payload.status,
    conclusion: payload.conclusion,
    detailsUrl: payload.details_url,
    output: payload.output,
    url: 'https://github.com/example/project/runs/13',
  };
  const store = {
    abandon: vi.fn(async () => claim),
    read: vi.fn(async () => claim),
    prepare: vi.fn(async () => ({ ...claim, phase: 'prepared' as const })),
    claim: vi.fn(async (): Promise<CheckClaim | null> => claim),
    finish: vi.fn(async (_claim: CheckClaim, _result: CheckPublicationResult): Promise<void> => {}),
  } satisfies CheckPublicationStore;
  const client: CheckClient = {
    getHead: vi.fn(async () => head),
    listChecks: vi.fn(async () => []),
    createCheck: vi.fn(async () => remote),
    getCheck: vi.fn(async () => remote),
  };
  const dispatch = createCheckDispatcher(store, () => client);
  return { claim, payload, remote, store, client, dispatch };
}
describe('durable terminal check dispatcher', () => {
  it('preserves required-work failure through confirmed remote and local completion', async () => {
    const x = setup();
    const result = await x.dispatch(options);
    expect(result).toMatchObject({ state: 'published', remoteId: 13 });
    expect(x.client.createCheck).toHaveBeenCalledWith(x.payload, expect.any(AbortSignal));
    expect(x.client.getCheck).toHaveBeenCalledWith(13, expect.any(AbortSignal));
    expect(x.store.finish).toHaveBeenCalledWith(x.claim, {
      kind: 'published',
      remoteId: 13,
      remoteUrl: x.remote.url,
    });
    expect(x.payload.conclusion).toBe('failure');
  });
  it('recovers an accepted send from app-owned readback without repeating POST', async () => {
    const x = setup(false);
    vi.mocked(x.client.listChecks).mockResolvedValue([x.remote]);
    expect(await x.dispatch(options)).toMatchObject({ state: 'published' });
    expect(x.client.createCheck).not.toHaveBeenCalled();
  });
  it('does not infer nonacceptance from an absent uncertain marker', async () => {
    const x = setup(false);
    expect(await x.dispatch(options)).toMatchObject({ state: 'uncertain' });
    expect(x.client.createCheck).not.toHaveBeenCalled();
    expect(x.store.finish).toHaveBeenCalledWith(x.claim, { kind: 'uncertain' });
  });
  it('reconciles before create even on the first lease', async () => {
    const x = setup();
    vi.mocked(x.client.listChecks).mockResolvedValue([x.remote]);
    expect(await x.dispatch(options)).toMatchObject({ state: 'published' });
    expect(x.client.createCheck).not.toHaveBeenCalled();
  });
  it('does no network work for a concurrent or deferred claim', async () => {
    const x = setup();
    x.store.claim.mockResolvedValue(null);
    expect(await x.dispatch(options)).toMatchObject({ state: 'busy' });
    expect(x.client.getHead).not.toHaveBeenCalled();
  });
  it('does no network work for revoked binding authority', async () => {
    const x = setup();
    x.store.claim.mockResolvedValue({ ...x.claim, authorityValid: false });
    expect(await x.dispatch(options)).toMatchObject({ state: 'stale' });
    expect(x.client.getHead).not.toHaveBeenCalled();
  });
  it('refuses stale PR heads before sending', async () => {
    const x = setup();
    vi.mocked(x.client.getHead).mockResolvedValue('b'.repeat(40));
    expect(await x.dispatch(options)).toMatchObject({ state: 'stale' });
    expect(x.client.createCheck).not.toHaveBeenCalled();
  });
  it('records stale when a push races publication without reporting current-head completion', async () => {
    const x = setup();
    vi.mocked(x.client.getHead).mockResolvedValueOnce(head).mockResolvedValue('b'.repeat(40));
    expect(await x.dispatch(options)).toMatchObject({ state: 'stale' });
    expect(x.store.finish).toHaveBeenCalledWith(x.claim, { kind: 'stale' });
  });
  it.each(['appId', 'headSha', 'externalId', 'name', 'conclusion', 'detailsUrl'] as const)(
    'refuses mismatched remote %s and never overwrites it',
    async (key) => {
      const x = setup();
      vi.mocked(x.client.listChecks).mockResolvedValue([
        { ...x.remote, [key]: key === 'appId' ? 42 : 'different' },
      ]);
      expect(await x.dispatch(options)).toMatchObject({ state: 'failed' });
      expect(x.client.createCheck).not.toHaveBeenCalled();
    },
  );
  it('rejects output drift on readback', async () => {
    const x = setup();
    vi.mocked(x.client.getCheck).mockResolvedValue({
      ...x.remote,
      output: { ...x.remote.output, summary: 'changed' },
    });
    expect(await x.dispatch(options)).toMatchObject({ state: 'failed' });
  });
  it('retains uncertainty on transport loss after create invocation', async () => {
    const x = setup();
    vi.mocked(x.client.createCheck).mockRejectedValue(new CheckClientError('uncertain'));
    expect(await x.dispatch(options)).toMatchObject({ state: 'uncertain' });
    expect(x.store.finish).toHaveBeenCalledWith(x.claim, { kind: 'uncertain' });
  });
  it('persists Retry-After for a definite create rejection', async () => {
    const x = setup();
    vi.mocked(x.client.createCheck).mockRejectedValue(new CheckClientError('rate_limited', 45000));
    expect(await x.dispatch(options)).toMatchObject({ state: 'deferred' });
    expect(x.store.finish).toHaveBeenCalledWith(x.claim, {
      kind: 'rate_limited',
      retryAfterMs: 45000,
    });
  });
  it('does not reset to create eligibility if readback is rate-limited after acceptance', async () => {
    const x = setup();
    vi.mocked(x.client.getCheck).mockRejectedValue(new CheckClientError('rate_limited', 45000));
    expect(await x.dispatch(options)).toMatchObject({ state: 'deferred' });
    expect(x.store.finish).toHaveBeenCalledWith(x.claim, {
      kind: 'uncertain',
      retryAfterMs: 45000,
    });
  });
  it('safe read failure before invoking create can return to prepared', async () => {
    const x = setup();
    vi.mocked(x.client.getHead).mockRejectedValue(new CheckClientError('unavailable'));
    expect(await x.dispatch(options)).toMatchObject({ state: 'deferred' });
    expect(x.client.createCheck).not.toHaveBeenCalled();
    expect(x.store.finish).toHaveBeenCalledWith(x.claim, { kind: 'not_sent', retryAfterMs: 1000 });
  });
  it('read failure during uncertain reconciliation cannot restore create eligibility', async () => {
    const x = setup(false);
    vi.mocked(x.client.getHead).mockRejectedValue(new CheckClientError('unavailable'));
    expect(await x.dispatch(options)).toMatchObject({ state: 'uncertain' });
    expect(x.store.finish).toHaveBeenCalledWith(x.claim, { kind: 'uncertain' });
  });
  it('never reports success when local completion commit fails', async () => {
    const x = setup();
    x.store.finish.mockRejectedValue(new Error('secret database diagnostics'));
    await expect(x.dispatch(options)).rejects.toThrow('Check dispatch database');
    expect(x.client.createCheck).toHaveBeenCalledTimes(1);
  });
  it('cancellation after remote acceptance remains uncertainty and returns cancellation', async () => {
    const x = setup(),
      controller = new AbortController();
    vi.mocked(x.client.createCheck).mockImplementation(async () => {
      controller.abort();
      throw new CheckClientError('uncertain');
    });
    expect(await x.dispatch({ ...options, signal: controller.signal })).toMatchObject({
      state: 'cancelled',
    });
    expect(x.store.finish).toHaveBeenCalledWith(x.claim, { kind: 'uncertain' });
  });
  it('does not report success for cancellation while committing completion', async () => {
    const x = setup(),
      controller = new AbortController();
    x.store.finish.mockImplementation(async () => {
      controller.abort();
    });
    expect(await x.dispatch({ ...options, signal: controller.signal })).toMatchObject({
      state: 'cancelled',
    });
  });
  it('rejects prior cancellation before creating any intent or HTTP request', async () => {
    const x = setup(),
      controller = new AbortController();
    controller.abort();
    await expect(x.dispatch({ ...options, signal: controller.signal })).rejects.toThrow(
      'cancelled',
    );
    expect(x.store.prepare).not.toHaveBeenCalled();
    expect(x.client.createCheck).not.toHaveBeenCalled();
  });
  it.each(['stale', 'conflict', 'rejected'] as const)(
    'records definitive %s without making a create call',
    async (reason) => {
      const x = setup();
      vi.mocked(x.client.getHead).mockRejectedValue(new CheckClientError(reason));
      expect(await x.dispatch(options)).toMatchObject({
        state: reason === 'stale' ? 'stale' : 'failed',
      });
      expect(x.client.createCheck).not.toHaveBeenCalled();
    },
  );
  it('records an unsupported Retry-After definite create rejection as failed, never eligible for automatic POST', async () => {
    const x = setup();
    vi.mocked(x.client.createCheck).mockRejectedValue(new CheckClientError('rejected'));
    expect(await x.dispatch(options)).toMatchObject({ state: 'failed' });
    expect(x.store.finish).toHaveBeenCalledWith(x.claim, { kind: 'failed' });
  });
  it('retains uncertainty if an accepted check cannot be read back due to HTTP rejection', async () => {
    const x = setup();
    vi.mocked(x.client.getCheck).mockRejectedValue(new CheckClientError('rejected'));
    expect(await x.dispatch(options)).toMatchObject({ state: 'uncertain' });
    expect(x.store.finish).toHaveBeenCalledWith(x.claim, { kind: 'uncertain' });
  });
  it('rejects extra payload fields such as annotations rather than sending unchecked content', () => {
    const x = setup();
    expect(() =>
      validateCheckPayload({
        ...x.claim,
        payload: { ...x.payload, annotations: [{ message: 'unsafe' }] },
      }),
    ).toThrow('invalid_payload');
  });
  it('preserves already-sanitized composer Markdown byte-for-byte', () => {
    const x = setup();
    x.payload.output.text = 'escaped \\*literal\\* and @\u200buser';
    expect(validateCheckPayload(x.claim).output.text).toBe(x.payload.output.text);
  });
});
