import type {
  IdentityCreateSession,
  IdentityMembership,
  IdentitySessionRecord,
  IdentitySessionStore,
} from '@ctr/db';
import { vi } from 'vitest';

export const IDENTITY_TENANT = '10000000-0000-4000-8000-000000000001';
export const IDENTITY_OTHER_TENANT = '10000000-0000-4000-8000-000000000002';
export const IDENTITY_REPOSITORY = '20000000-0000-4000-8000-000000000001';
export const IDENTITY_USER = { id: '42', login: 'signed-in-person' };
const key = (tenantId: string, secretHash: string) => `${tenantId}|${secretHash}`;

/** Controlled service port for route tests. This is not PostgreSQL acceptance. */
export function identityMemory() {
  const states = new Map<string, { encryptedVerifier: string; expiresAt: number }>();
  const sessions = new Map<string, IdentitySessionRecord>();
  const membership: { value: IdentityMembership | null; repositoryAvailable: boolean } = {
    value: {
      memberId: '30000000-0000-4000-8000-000000000001',
      organizationId: '40000000-0000-4000-8000-000000000001',
      roleKeys: ['read_only_observer'],
      fingerprint: 'a'.repeat(64),
      repository: {
        id: IDENTITY_REPOSITORY,
        githubRepoId: '1234',
        fullName: 'trusted/repository',
        installationId: '50000000-0000-4000-8000-000000000001',
      },
    },
    repositoryAvailable: true,
  };
  const flags = { readsAllowed: true, closed: false };
  const store = {
    putState: vi.fn<IdentitySessionStore['putState']>(async (input) => {
      states.set(key(input.tenantId, input.stateHash), {
        encryptedVerifier: input.encryptedVerifier,
        expiresAt: input.expiresAt,
      });
      return true;
    }),
    consumeState: vi.fn<IdentitySessionStore['consumeState']>(async (tenantId, stateHash) => {
      const id = key(tenantId, stateHash);
      const state = states.get(id);
      states.delete(id);
      return state && state.expiresAt > Date.now() ? state : null;
    }),
    member: vi.fn<IdentitySessionStore['member']>(async (input) => {
      if (
        input.tenantId !== IDENTITY_TENANT ||
        input.githubUserId !== IDENTITY_USER.id ||
        !membership.value
      )
        return null;
      const { repository, ...member } = membership.value;
      return input.repositoryId === IDENTITY_REPOSITORY &&
        membership.repositoryAvailable &&
        repository
        ? { ...member, repository }
        : member;
    }),
    createSession: vi.fn<IdentitySessionStore['createSession']>(
      async (input: IdentityCreateSession) => {
        sessions.set(key(input.tenantId, input.sessionHash), { ...input, lastSeenAt: Date.now() });
        return true;
      },
    ),
    session: vi.fn<IdentitySessionStore['session']>(
      async (tenantId, sessionHash) => sessions.get(key(tenantId, sessionHash)) ?? null,
    ),
    refreshSession: vi.fn<IdentitySessionStore['refreshSession']>(async (input) => {
      const id = key(input.tenantId, input.sessionHash);
      const session = sessions.get(id);
      if (!session || session.privilegeFingerprint !== input.expectedPrivilegeFingerprint)
        return false;
      sessions.delete(id);
      sessions.set(key(input.tenantId, input.newSessionHash), {
        ...session,
        sessionHash: input.newSessionHash,
        csrfHash: input.newCsrfHash,
        privilegeFingerprint: input.privilegeFingerprint,
        lastSeenAt: Date.now(),
      });
      return true;
    }),
    revokeSession: vi.fn<IdentitySessionStore['revokeSession']>(async (tenantId, sessionHash) => {
      sessions.delete(key(tenantId, sessionHash));
    }),
    permissionSnapshot: vi.fn<NonNullable<IdentitySessionStore['permissionSnapshot']>>(
      async (input) => {
        const session = sessions.get(key(input.tenantId, input.sessionHash));
        if (!session || session.githubUserId !== input.githubUserId) return null;
        const repository = membership.value?.repository;
        const observedAtMs = Date.now();
        return {
          refreshId: '80000000-0000-4000-8000-000000000001',
          observedAtMs,
          expiresAtMs: observedAtMs + 300_000,
          repositories:
            repository && membership.repositoryAvailable
              ? [
                  {
                    repositoryId: repository.id,
                    installationId: repository.installationId,
                    githubRepoId: repository.githubRepoId,
                    githubInstallationId: '5678',
                    fullName: repository.fullName,
                  },
                ]
              : [],
        };
      },
    ),
    reviews: vi.fn<IdentitySessionStore['reviews']>(async () => ({
      allowed: flags.readsAllowed,
      reviews: flags.readsAllowed
        ? [
            {
              id: '60000000-0000-4000-8000-000000000001',
              headSha: 'a'.repeat(40),
              status: 'completed',
              decision: 'non_blocking',
            },
          ]
        : [],
    })),
    close: vi.fn<IdentitySessionStore['close']>(async () => {
      flags.closed = true;
    }),
  } satisfies IdentitySessionStore;
  return { store, states, sessions, membership, flags };
}
