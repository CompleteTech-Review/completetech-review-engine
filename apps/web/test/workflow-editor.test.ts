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
