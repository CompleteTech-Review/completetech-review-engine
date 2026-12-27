import { describe, expect, it, vi } from 'vitest';
import { parseDraft, validateDraft } from '../app/dashboard/[tenantId]/workflow-data';

const tenant = '11111111-1111-1111-1111-111111111111';
const identity = { userId: '1', login: 'user', csrf: 'a'.repeat(43) };
const session = { tenantId: tenant, user: { id: '1', login: 'user' }, csrf: identity.csrf };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('workflow editor validation', () => {
  it('parses JSON and rejects malformed or oversized drafts', () => {
    expect(parseDraft('{"version":1}')).toEqual({ version: 1 });
    expect(() => parseDraft('{bad')).toThrow();
    expect(() => parseDraft(' '.repeat(256 * 1024 + 1))).toThrow();
  });
  it('posts the parsed draft with tenant and CSRF and returns diagnostics', async () => {
    const result = {
      valid: false,
      graphValid: false,
      complete: false,
      errors: [{ code: 'invalid_document', path: ['nodes', '0'], message: 'Bad node' }],
    };
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response(session))
      .mockResolvedValueOnce(response(result))
      .mockResolvedValueOnce(response(session));
    expect(await validateDraft(tenant, identity, { nodes: [] }, fetcher)).toEqual(result);
    expect(fetcher.mock.calls[1]![0]).toBe('/workflow-versions/validate');
    expect(fetcher.mock.calls[1]![1]).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        'x-tenant-id': tenant,
        'x-ctr-csrf': identity.csrf,
      },
      body: '{"nodes":[]}',
    });
  });
  it.each([401, 403, 503])(
    'does not return results when the session is denied (%s)',
    async (status) => {
      const fetcher = vi.fn().mockResolvedValue(response({}, status));
      await expect(validateDraft(tenant, identity, {}, fetcher)).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it('rejects endpoint failures, malformed diagnostics and changed sessions', async () => {
    for (const responses of [
      [response(session), response({}, 403)],
      [response(session), response({ valid: true })],
      [
        response(session),
        response({ valid: false, graphValid: true, complete: false, errors: [] }),
        response({ ...session, csrf: 'b'.repeat(43) }),
      ],
    ]) {
      const fetcher = vi.fn();
      for (const item of responses) fetcher.mockResolvedValueOnce(item);
      await expect(validateDraft(tenant, identity, {}, fetcher)).rejects.toThrow();
    }
  });
});

it('bounds deeply nested previews and falls back if formatting fails', async () => {
  const { previewDraft } = await import('../app/dashboard/[tenantId]/workflow-data');
  const source = '['.repeat(1000) + '[' + '0,'.repeat(119999) + '0' + ']' + ']'.repeat(1000);
  const draft = parseDraft(source);
  expect(previewDraft(draft)).toBe(source);
  expect(previewDraft({ text: '[{}]' })).toBe('{\n  "text": "[{}]"\n}');
  const stringify = vi.spyOn(JSON, 'stringify');
  stringify
    .mockImplementationOnce(() => '{"a":1}')
    .mockImplementationOnce(() => {
      throw new Error('format');
    });
  expect(previewDraft({ a: 1 })).toBe('{"a":1}');
  stringify.mockRestore();
});

it('classifies session failures separately from workflow permissions', async () => {
  const { SessionError } = await import('../app/dashboard/[tenantId]/workflow-data');
  const failure = vi.fn().mockResolvedValueOnce(response({}, 401));
  await expect(validateDraft(tenant, identity, {}, failure)).rejects.toBeInstanceOf(SessionError);
  const denied = vi
    .fn()
    .mockResolvedValueOnce(response(session))
    .mockResolvedValueOnce(response({}, 403))
    .mockResolvedValueOnce(response(session));
  const error = await validateDraft(tenant, identity, {}, denied).catch((err: unknown) => err);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(SessionError);
  const changed = vi
    .fn()
    .mockResolvedValueOnce(response(session))
    .mockResolvedValueOnce(
      response({ valid: false, graphValid: true, complete: false, errors: [] }),
    )
    .mockResolvedValueOnce(response({ ...session, csrf: 'b'.repeat(43) }));
  await expect(validateDraft(tenant, identity, {}, changed)).rejects.toBeInstanceOf(SessionError);
});

it.each([401, 403])('rechecks the session after validation denial %s', async (status) => {
  const { SessionError } = await import('../app/dashboard/[tenantId]/workflow-data');
  for (const finalSession of [response({}, 401), response({ ...session, csrf: 'b'.repeat(43) })]) {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(response(session))
      .mockResolvedValueOnce(response({}, status))
      .mockResolvedValueOnce(finalSession);
    await expect(validateDraft(tenant, identity, {}, fetcher)).rejects.toBeInstanceOf(SessionError);
    expect(fetcher).toHaveBeenCalledTimes(3);
  }
  const matching = vi
    .fn()
    .mockResolvedValueOnce(response(session))
    .mockResolvedValueOnce(response({}, status))
    .mockResolvedValueOnce(response(session));
  const error = await validateDraft(tenant, identity, {}, matching).catch((err: unknown) => err);
  expect(error).toBeInstanceOf(Error);
  expect(error).not.toBeInstanceOf(SessionError);
  expect(matching).toHaveBeenCalledTimes(3);
});
