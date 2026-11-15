import { createHash } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import type { AuthorizationAuditStore } from '@ctr/db';
import { describe, expect, it, vi } from 'vitest';
import type { GitHubUserClient } from '../src/github-user-client.js';
import { createIdentityCipher } from '../src/identity-crypto.js';
import { createIdentityService } from '../src/identity-service.js';
import {
  identityMemory,
  IDENTITY_TENANT,
  IDENTITY_OTHER_TENANT,
  IDENTITY_REPOSITORY,
  IDENTITY_USER,
} from './support/identity-memory.js';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

describe('repository authorization at the identity resolver', () => {
  it('accepts case-only provider names and denies changed identity, name, permissions or binding', async () => {
    const memory = identityMemory();
    const cipher = createIdentityCipher({
      activeKeyId: 'test',
      keys: { test: Buffer.alloc(32, 7).toString('base64') },
    });
    const audit = {
      writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>().mockResolvedValue(),
      writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
      close: vi.fn<() => Promise<void>>().mockResolvedValue(),
    };
    const client = {
      authorizeUrl: vi.fn<GitHubUserClient['authorizeUrl']>(),
      exchange: vi.fn<GitHubUserClient['exchange']>(),
      user: vi.fn<GitHubUserClient['user']>().mockResolvedValue(IDENTITY_USER),
      repository: vi.fn<GitHubUserClient['repository']>(),
    } satisfies GitHubUserClient;
    const service = createIdentityService({
      publicOrigin: 'https://identity.example.test',
      clientId: 'test-client',
      appNamespace: 'review',
      githubAppId: '9001',
      cipher,
      client,
      store: memory.store,
      audit,
    });
    const secret = 'a'.repeat(43);
    const csrf = 'b'.repeat(43);
    const sessionId = '70000000-0000-4000-8000-000000000001';
    const expiresAt = Date.now() + 60_000;
    const context = 'https://identity.example.test|test-client|review|9001';
    const cookie = {
      tenantId: IDENTITY_TENANT,
      sessionId,
      githubUserId: IDENTITY_USER.id,
      secret,
      csrf,
      expiresAt,
    };
    await memory.store.createSession({
      id: sessionId,
      tenantId: IDENTITY_TENANT,
      sessionHash: hash(secret),
      csrfHash: hash(csrf),
      memberId: memory.membership.value!.memberId,
      githubUserId: IDENTITY_USER.id,
      login: IDENTITY_USER.login,
      encryptedToken: cipher.seal(
        'oauth_token',
        `${context}|${IDENTITY_TENANT}|${sessionId}|${IDENTITY_USER.id}`,
        'synthetic-token',
      ),
      privilegeFingerprint: memory.membership.value!.fingerprint,
      tokenExpiresAt: expiresAt,
      absoluteExpiresAt: expiresAt,
    });
    const request = {
      method: 'GET',
      headers: {
        cookie: `__Host-ctr_review_session=${IDENTITY_TENANT}.${cipher.seal('session_cookie', `${context}|${IDENTITY_TENANT}`, JSON.stringify(cookie))}`,
      },
      params: { tenantId: IDENTITY_TENANT, repositoryId: IDENTITY_REPOSITORY },
    } as unknown as FastifyRequest;
    try {
      const resolve = service.authorization.resolve!;
      client.repository.mockResolvedValue({
        id: '1234',
        fullName: 'Trusted/Repository',
        canRead: true,
      });
      expect((await resolve(request, new AbortController().signal))?.actions).toContain(
        'review_read',
      );
      for (const remote of [
        null,
        { id: '9999', fullName: 'Trusted/Repository', canRead: true },
        { id: '1234', fullName: 'trusted/other', canRead: true },
        { id: '1234', fullName: 'Trusted/Repository', canRead: false },
      ]) {
        client.repository.mockResolvedValue(remote);
        expect((await resolve(request, new AbortController().signal))?.actions).not.toContain(
          'review_read',
        );
      }
      client.repository.mockResolvedValue({
        id: '1234',
        fullName: 'Trusted/Repository',
        canRead: true,
      });
      memory.membership.repositoryAvailable = false;
      expect((await resolve(request, new AbortController().signal))?.actions).not.toContain(
        'review_read',
      );
      memory.membership.repositoryAvailable = true;
      const otherTenant = {
        ...request,
        params: { tenantId: IDENTITY_OTHER_TENANT, repositoryId: IDENTITY_REPOSITORY },
      } as FastifyRequest;
      expect((await resolve(otherTenant, new AbortController().signal))?.actions).not.toContain(
        'review_read',
      );
    } finally {
      await service.close();
    }
  });
});
