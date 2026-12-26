import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  createWebhookAcceptance,
  type VerifiedWebhookRequest,
  type WebhookAcceptanceRecord,
  type WebhookStoredAcceptance,
} from '../src/webhook-acceptance.js';

const guid = 'd1bc270b-298a-4d86-9715-a67209eacde7';
const referenceId = '662ec59f-150a-4dd9-8c7f-f449d7121de9';
const payload = { installation: { id: 123 }, repository: { id: '9007199254740992' } };
function request(body: unknown = payload): VerifiedWebhookRequest {
  return {
    app: 'review',
    rawBody: Buffer.from(JSON.stringify(body)),
    headers: {
      'x-github-delivery': guid,
      'x-github-event': 'pull_request',
      'content-type': 'application/json',
      'x-hub-signature-256': 'secret-signature-marker',
      authorization: 'secret-authorization-marker',
      cookie: 'secret-cookie-marker',
      'x-forwarded-for': 'untrusted-address',
      'x-github-hook-id': '77',
    },
    keyGeneration: 'previous',
  };
}
function setup(result: WebhookStoredAcceptance = { kind: 'ready', referenceId, queued: false }) {
  const accept = vi.fn(async (_record: WebhookAcceptanceRecord, _signal?: AbortSignal) => result);
  const dispatch = vi.fn(async (_reference: string, _signal?: AbortSignal) => true);
  const handle = createWebhookAcceptance({
    appIds: { review: '7001', planner: '7002' },
    store: { accept },
    dispatch,
  });
  return { accept, dispatch, handle };
}

describe('post-signature acceptance adapter (unit protocol evidence)', () => {
  it('preserves signed bytes, uses configured App ID, and retains only operational headers', async () => {
    const { handle, accept, dispatch } = setup();
    const incoming = request({ ...payload, app_id: 'attacker-app', tenant_id: 'attacker-tenant' });
    expect(await handle(incoming)).toEqual({ statusCode: 202, outcome: 'queued' });
    const record = accept.mock.calls[0]?.[0];
    expect(record).toMatchObject({
      app: 'review',
      appId: '7001',
      installationId: '123',
      repositoryId: '9007199254740992',
      deliveryId: guid,
      event: 'pull_request',
      keyGeneration: 'previous',
      digest: createHash('sha256').update(incoming.rawBody).digest('hex'),
    });
    expect(record?.rawBody).toBe(incoming.rawBody);
    expect(record?.headers).toEqual({
      'x-github-delivery': guid,
      'x-github-event': 'pull_request',
      'content-type': 'application/json',
      'x-github-hook-id': '77',
    });
    expect(dispatch).toHaveBeenCalledWith(referenceId, undefined);
  });

  it('does not dispatch until durable acceptance has resolved', async () => {
    const { handle, accept, dispatch } = setup();
    let commit!: (result: WebhookStoredAcceptance) => void;
    accept.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          commit = resolve;
        }),
    );
    const pending = handle(request());
    expect(dispatch).not.toHaveBeenCalled();
    commit({ kind: 'ready', referenceId, queued: false });
    await expect(pending).resolves.toEqual({ statusCode: 202, outcome: 'queued' });
  });

  it('does not acknowledge unconfirmed sends or unknown commit outcomes', async () => {
    const { handle, accept, dispatch } = setup();
    dispatch.mockResolvedValueOnce(false);
    await expect(handle(request())).resolves.toEqual({ statusCode: 503, outcome: 'unavailable' });
    accept.mockRejectedValueOnce(new Error('credential-and-payload-marker'));
    await expect(handle(request())).resolves.toEqual({ statusCode: 503, outcome: 'unavailable' });
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('acknowledges an immutable matching duplicate only when the store says queued', async () => {
    const { handle, dispatch } = setup({ kind: 'ready', referenceId, queued: true });
    expect(await handle(request())).toEqual({ statusCode: 202, outcome: 'queued' });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each(['unmapped', 'conflict'] as const)('never dispatches a %s binding', async (kind) => {
    const { handle, dispatch } = setup({ kind });
    expect((await handle(request())).statusCode).toBe(kind === 'conflict' ? 409 : 503);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('preserves planner app qualification and decodes one form payload', async () => {
    const { handle, accept } = setup();
    const incoming = request();
    await handle({
      ...incoming,
      app: 'planner',
      rawBody: Buffer.from(new URLSearchParams({ payload: JSON.stringify(payload) }).toString()),
      headers: { ...incoming.headers, 'content-type': 'application/x-www-form-urlencoded' },
    });
    expect(accept.mock.calls[0]?.[0]).toMatchObject({ app: 'planner', appId: '7002', payload });
  });

  it.each([
    { installation: { id: 0 } },
    { installation: { id: -1 } },
    { installation: { id: 9007199254740992 } },
    { installation: { id: '01' } },
    { installation: { id: '9223372036854775808' } },
    { installation: { id: '1' }, repository: null },
    { installation: { id: '1' }, repository: { id: 'bad' } },
    [],
    null,
  ])('rejects invalid signed identities without database effects: %j', async (body) => {
    const { handle, accept } = setup();
    expect((await handle(request(body))).statusCode).toBe(400);
    expect(accept).not.toHaveBeenCalled();
  });

  it('leaves tenantless bootstrap/control events explicitly unavailable', async () => {
    const { handle, accept } = setup();
    expect(await handle(request({ zen: 'hello' }))).toEqual({
      statusCode: 503,
      outcome: 'unavailable',
    });
    expect(accept).not.toHaveBeenCalled();
  });

  it.each([
    { event: 'ping', body: payload },
    { event: 'installation', body: { ...payload, action: 'created' } },
    {
      event: 'github_app_authorization',
      body: { ...payload, action: 'revoked', sender: { id: 1001 } },
    },
  ])(
    'leaves $event control/bootstrap unavailable even for a known installation',
    async ({ event, body }) => {
      const { handle, accept, dispatch } = setup();
      const incoming = request(body);
      expect(
        await handle({ ...incoming, headers: { ...incoming.headers, 'x-github-event': event } }),
      ).toEqual({ statusCode: 503, outcome: 'unavailable' });
      expect(accept).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
    },
  );

  it.each([
    { 'x-github-delivery': [guid, guid] },
    { 'x-github-delivery': 'bad' },
    { 'x-github-event': 'pull_request\nsecret' },
    { 'x-github-event': 'x'.repeat(65) },
    { 'x-github-hook-id': 'x'.repeat(129) },
    { 'x-github-hook-id': ['1', '2'] },
    { 'content-type': 'text/plain' },
  ])('rejects malformed separately unauthenticated metadata: %j', async (headers) => {
    const { handle, accept } = setup();
    const incoming = request();
    expect(
      (await handle({ ...incoming, headers: { ...incoming.headers, ...headers } })).statusCode,
    ).toBe(400);
    expect(accept).not.toHaveBeenCalled();
  });

  it.each([Buffer.from('{broken'), Buffer.from([0xc0, 0xaf])])(
    'rejects malformed JSON/UTF-8 bytes without effects',
    async (rawBody) => {
      const { handle, accept } = setup();
      expect((await handle({ ...request(), rawBody })).statusCode).toBe(400);
      expect(accept).not.toHaveBeenCalled();
    },
  );

  it('rejects ambiguous form payload fields', async () => {
    const { handle, accept } = setup();
    const incoming = request();
    const form = new URLSearchParams();
    form.append('payload', JSON.stringify(payload));
    form.append('payload', JSON.stringify(payload));
    expect(
      (
        await handle({
          ...incoming,
          rawBody: Buffer.from(form.toString()),
          headers: { ...incoming.headers, 'content-type': 'application/x-www-form-urlencoded' },
        })
      ).statusCode,
    ).toBe(400);
    expect(accept).not.toHaveBeenCalled();
  });

  it('propagates cancellation and never acknowledges after disconnection', async () => {
    const { handle, accept, dispatch } = setup();
    const controller = new AbortController();
    const incoming = { ...request(), signal: controller.signal };
    accept.mockImplementationOnce(async () => {
      controller.abort();
      return { kind: 'ready', referenceId, queued: false };
    });
    expect((await handle(incoming)).statusCode).toBe(503);
    expect(accept.mock.calls[0]?.[1]).toBe(controller.signal);
    expect(dispatch).not.toHaveBeenCalled();
    expect((await handle(incoming)).statusCode).toBe(503);
    expect(accept).toHaveBeenCalledTimes(1);
  });
});
