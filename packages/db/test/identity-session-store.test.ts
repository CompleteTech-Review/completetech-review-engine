import { createHash, randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  openIdentitySessionStore,
  type IdentityCreateSession,
} from '../src/identity-session-store.js';
import { startIdentitySessionFixture } from './support/identity-session-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);
const hash = (value = randomUUID()) => createHash('sha256').update(value).digest('hex');
// Structural ciphertext fixture only. Actual cryptographic opening is exercised by API tests.
const ciphertext = `v1.fixture.${'A'.repeat(16)}.c3ludGhldGljLWNpcGhlcnRleHQ.${'A'.repeat(22)}`;
const options = {
  connectionString: 'postgresql://test:TEST_ONLY@127.0.0.1:1/postgres',
  appNamespace: 'review' as const,
  githubAppId: '8001',
};

describe('identity session input boundary', () => {
  it('rejects invalid configuration without a migration credential fallback', () => {
    for (const invalid of [
      {},
      { ...options, connectionString: 'https://example.com' },
      { ...options, connectionString: 'postgresql://localhost/postgres' },
      { ...options, connectionString: 'postgresql://user@localhost/postgres' },
      { ...options, connectionString: 'postgresql://user:password@localhost/' },
      { ...options, connectionString: 'postgresql://user:password@localhost/postgres?user=' },
      {
        ...options,
        connectionString: 'postgresql://user:password@localhost/postgres?host=localhost&host=',
      },
      { ...options, connectionString: 'postgresql://user:password@localhost/postgres?port=0' },
      { ...options, appNamespace: 'untrusted' },
      { ...options, githubAppId: '0' },
      { ...options, githubAppId: '9223372036854775808' },
      { ...options, schema: 'public,other' },
    ]) {
      expect(() => openIdentitySessionStore(invalid as never)).toThrow(
        'Identity session invalid_input',
      );
    }
  });
  it('rejects invalid cleanup tenant and batch bounds before connecting', async () => {
    const store = openIdentitySessionStore(options);
    try {
      for (const limit of [0, -1, 101, 1.5, NaN]) {
        await expect(
          store.cleanupExpired('10000000-0000-4000-8000-000000000001', limit),
        ).rejects.toThrow('Identity session invalid_input');
      }
      await expect(store.cleanupExpired('invalid-tenant', 1)).rejects.toThrow(
        'Identity session invalid_input',
      );
    } finally {
      await store.close();
    }
  });
  it('rejects invalid hashes, identifiers and plaintext credentials before connecting', async () => {
    const store = openIdentitySessionStore(options);
    try {
      await expect(store.putState(null as never)).rejects.toThrow('Identity session invalid_input');
      await expect(store.createSession(null as never)).rejects.toThrow(
        'Identity session invalid_input',
      );
      await expect(store.session('bad', hash())).rejects.toThrow('Identity session invalid_input');
      await expect(store.session(randomUUID(), 'bad')).rejects.toThrow(
        'Identity session invalid_input',
      );
      await expect(
        store.putState({
          tenantId: randomUUID(),
          stateHash: hash(),
          encryptedVerifier: 'plaintext-verifier',
          expiresAt: Date.now() + 60_000,
        }),
      ).rejects.toThrow('Identity session invalid_input');
      await expect(
        store.createSession({
          id: randomUUID(),
          tenantId: randomUUID(),
          sessionHash: hash(),
          csrfHash: hash(),
          memberId: randomUUID(),
          githubUserId: '1001',
          login: 'alice',
          encryptedToken: 'ghu_TEST_ONLY_NOT_CIPHERTEXT',
          privilegeFingerprint: hash(),
          tokenExpiresAt: Date.now() + 60_000,
          absoluteExpiresAt: Date.now() + 60_000,
        }),
      ).rejects.toThrow('Identity session invalid_input');
      await expect(
        store.refreshSession({
          tenantId: randomUUID(),
          sessionHash: hash(),
          newSessionHash: hash(),
          newCsrfHash: 'bad',
          expectedPrivilegeFingerprint: hash(),
          privilegeFingerprint: hash(),
        }),
      ).rejects.toThrow('Identity session invalid_input');
      await expect(
        store.reviews({
          tenantId: randomUUID(),
          sessionHash: hash(),
          githubUserId: '1001',
          repositoryId: randomUUID(),
          githubRepoId: '1',
          fullName: '../user',
        }),
      ).rejects.toThrow('Identity session invalid_input');
    } finally {
      await store.close();
    }
  });
});

describe.skipIf(!enabled)('identity store with real restricted PostgreSQL roles', () => {
  let fixture: Awaited<ReturnType<typeof startIdentitySessionFixture>>;
  let membershipStore: ReturnType<typeof openIdentitySessionStore>;
  beforeAll(async () => {
    fixture = await startIdentitySessionFixture();
    membershipStore = fixture.store();
  }, 30_000);
  afterAll(async () => {
    await fixture?.close();
  });
  const makeSession = async (
    tenantId?: string,
    store = membershipStore,
  ): Promise<IdentityCreateSession> => {
    const tenant = tenantId ?? fixture.tenantA;
    const user = tenant === fixture.tenantB ? '2002' : '1001';
    const member = await store.member({ tenantId: tenant, githubUserId: user });
    return {
      id: randomUUID(),
      tenantId: tenant,
      sessionHash: hash(),
      csrfHash: hash(),
      memberId: member!.memberId,
      githubUserId: user,
      login: user === '1001' ? 'alice' : 'bob',
      encryptedToken: ciphertext,
      privilegeFingerprint: member!.fingerprint,
      tokenExpiresAt: Date.now() + 300_000,
      absoluteExpiresAt: Date.now() + 240_000,
    };
  };

  it('keeps snapshots scoped, invalidates old workers and rechecks current access', async () => {
    const store = fixture.store();
    const session = await makeSession();
    expect(await store.createSession(session)).toBe(true);
    const scope = {
      tenantId: session.tenantId,
      sessionHash: session.sessionHash,
      githubUserId: session.githubUserId,
    };
    const first = await store.beginPermissionRefresh!(scope);
    expect(first?.repositories).toEqual([
      {
        repositoryId: fixture.repositoryA,
        installationId: fixture.installationA,
        githubRepoId: '101',
        githubInstallationId: '101',
        fullName: 'tenant-a/repo-a',
      },
    ]);
    expect(
      await store.completePermissionRefresh!({
        ...scope,
        refreshId: first!.refreshId,
        repositories: first!.repositories,
      }),
    ).toBe(true);
    expect((await store.permissionSnapshot!(scope))?.repositories).toEqual(first!.repositories);
    expect(await store.permissionSnapshot!({ ...scope, githubUserId: '2002' })).toBeNull();
    const second = await store.beginPermissionRefresh!(scope);
    expect(await store.permissionSnapshot!(scope)).toBeNull();
    // A failed newer provider request must not be overwritten by a stale success.
    expect(
      await store.completePermissionRefresh!({
        ...scope,
        refreshId: first!.refreshId,
        repositories: first!.repositories,
      }),
    ).toBe(false);
    expect(await store.permissionSnapshot!(scope)).toBeNull();
    expect(
      await store.completePermissionRefresh!({
        ...scope,
        refreshId: second!.refreshId,
        repositories: second!.repositories,
      }),
    ).toBe(true);
    try {
      await fixture.admin.query(
        `UPDATE "${fixture.schema}".installations SET suspended_at=statement_timestamp() WHERE id=$1`,
        [fixture.installationA],
      );
      expect((await store.permissionSnapshot!(scope))?.repositories).toEqual([]);
    } finally {
      await fixture.admin.query(
        `UPDATE "${fixture.schema}".installations SET suspended_at=NULL WHERE id=$1`,
        [fixture.installationA],
      );
    }
    await fixture.admin.query(
      `UPDATE "${fixture.schema}".identity_sessions SET permission_observed_at=statement_timestamp()-interval '5 minutes' WHERE id=$1`,
      [session.id],
    );
    expect(await store.permissionSnapshot!(scope)).toBeNull();
    const third = await store.beginPermissionRefresh!(scope);
    expect(
      await store.completePermissionRefresh!({
        ...scope,
        refreshId: third!.refreshId,
        repositories: third!.repositories,
      }),
    ).toBe(true);
    const grant = await fixture.admin.query<{ role_id: string; granted_at: string }>(
      `DELETE FROM "${fixture.schema}".member_roles WHERE tenant_id=$1 AND member_id=$2 RETURNING role_id,granted_at::text`,
      [fixture.tenantA, fixture.memberA],
    );
    try {
      expect(await store.permissionSnapshot!(scope)).toBeNull();
      expect(await store.beginPermissionRefresh!(scope)).toBeNull();
    } finally {
      for (const row of grant.rows)
        await fixture.admin.query(
          `INSERT INTO "${fixture.schema}".member_roles(tenant_id,member_id,role_id,granted_at) VALUES($1,$2,$3,$4)`,
          [fixture.tenantA, fixture.memberA, row.role_id, row.granted_at],
        );
    }
    expect(await store.permissionSnapshot!(scope)).toBeNull();
    const fourth = await store.beginPermissionRefresh!(scope);
    const newSessionHash = hash();
    expect(
      await store.refreshSession({
        tenantId: scope.tenantId,
        sessionHash: scope.sessionHash,
        newSessionHash,
        newCsrfHash: hash(),
        expectedPrivilegeFingerprint: session.privilegeFingerprint,
        privilegeFingerprint: session.privilegeFingerprint,
      }),
    ).toBe(true);
    expect(
      await store.completePermissionRefresh!({
        ...scope,
        refreshId: fourth!.refreshId,
        repositories: fourth!.repositories,
      }),
    ).toBe(false);
    expect(await store.permissionSnapshot!({ ...scope, sessionHash: newSessionHash })).toBeNull();
  });

  it('copies validated permission fields before async persistence and ignores toJSON', async () => {
    const store = fixture.store();
    const session = await makeSession();
    expect(await store.createSession(session)).toBe(true);
    const scope = {
      tenantId: session.tenantId,
      sessionHash: session.sessionHash,
      githubUserId: session.githubUserId,
    };
    const refresh = await store.beginPermissionRefresh!(scope);
    const repo = { ...refresh!.repositories[0]!, toJSON: () => ({ fullName: 'attacker/repo' }) };
    const submitted = [repo];
    const completion = store.completePermissionRefresh!({
      ...scope,
      refreshId: refresh!.refreshId,
      repositories: submitted,
    });
    repo.fullName = 'attacker/repo';
    submitted.length = 0;
    expect(await completion).toBe(true);
    expect((await store.permissionSnapshot!(scope))?.repositories).toEqual(refresh!.repositories);
  });

  it('does not revive a previous snapshot after an eligibility read fails', async () => {
    const store = fixture.store();
    const session = await makeSession();
    expect(await store.createSession(session)).toBe(true);
    const scope = {
      tenantId: session.tenantId,
      sessionHash: session.sessionHash,
      githubUserId: session.githubUserId,
    };
    const first = await store.beginPermissionRefresh!(scope);
    expect(await store.completePermissionRefresh!({ ...scope, ...first! })).toBe(true);
    expect((await store.permissionSnapshot!(scope))?.repositories).toEqual(first!.repositories);
    const rename = (name: string) =>
      fixture.admin.query(`UPDATE "${fixture.schema}".repositories SET full_name=$1 WHERE id=$2`, [
        name,
        fixture.repositoryA,
      ]);
    try {
      await rename('invalid-candidate-name');
      await expect(store.beginPermissionRefresh!(scope)).rejects.toThrow(
        'Identity session unavailable',
      );
    } finally {
      await rename('tenant-a/repo-a');
    }
    expect(await store.permissionSnapshot!(scope)).toBeNull();
  });

  it('commits snapshot invalidation when the eligible repository budget overflows', async () => {
    const store = fixture.store();
    const session = await makeSession();
    expect(await store.createSession(session)).toBe(true);
    const scope = {
      tenantId: session.tenantId,
      sessionHash: session.sessionHash,
      githubUserId: session.githubUserId,
    };
    const refresh = await store.beginPermissionRefresh!(scope);
    expect(
      await store.completePermissionRefresh!({
        ...scope,
        refreshId: refresh!.refreshId,
        repositories: refresh!.repositories,
      }),
    ).toBe(true);
    try {
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".repositories(tenant_id,organization_id,installation_id,github_repo_id,full_name)
        SELECT $1,$2,$3,1000000+n,'tenant-a/overflow-'||n FROM generate_series(1,1000) n`,
        [fixture.tenantA, fixture.orgA, fixture.installationA],
      );
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".repository_installation_bindings(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id)
        SELECT tenant_id,id,$3,organization_id,'review',8001 FROM "${fixture.schema}".repositories WHERE tenant_id=$1 AND organization_id=$2 AND github_repo_id BETWEEN 1000001 AND 1001000`,
        [fixture.tenantA, fixture.orgA, fixture.installationA],
      );
      expect(await store.beginPermissionRefresh!(scope)).toBeNull();
    } finally {
      await fixture.admin.query(
        `DELETE FROM "${fixture.schema}".repository_installation_bindings WHERE tenant_id=$1 AND repository_id IN (SELECT id FROM "${fixture.schema}".repositories WHERE tenant_id=$1 AND github_repo_id BETWEEN 1000001 AND 1001000)`,
        [fixture.tenantA],
      );
      await fixture.admin.query(
        `DELETE FROM "${fixture.schema}".repositories WHERE tenant_id=$1 AND github_repo_id BETWEEN 1000001 AND 1001000`,
        [fixture.tenantA],
      );
    }
    expect(await store.permissionSnapshot!(scope)).toBeNull();
  }, 30_000);

  it('commits one-use app-qualified states and refuses conflicting retry/foreign tenant', async () => {
    const store = fixture.store();
    const state = {
      tenantId: fixture.tenantA,
      stateHash: hash(),
      encryptedVerifier: ciphertext,
      expiresAt: Date.now() + 60_000,
    };
    expect(await store.putState(state)).toBe(true);
    expect(await store.putState(state)).toBe(true);
    expect(
      await store.putState({ ...state, encryptedVerifier: ciphertext.replace('fixture', 'other') }),
    ).toBe(false);
    expect(await store.consumeState(fixture.tenantB, state.stateHash)).toBeNull();
    expect(
      await fixture
        .store({ appNamespace: 'planner', githubAppId: '8002' })
        .consumeState(fixture.tenantA, state.stateHash),
    ).toBeNull();
    const results = await Promise.all([
      store.consumeState(fixture.tenantA, state.stateHash),
      store.consumeState(fixture.tenantA, state.stateHash),
    ]);
    expect(results.filter(Boolean)).toEqual([
      { encryptedVerifier: ciphertext, expiresAt: state.expiresAt },
    ]);
  });

  it('bounds state lifetime and the concurrent pending budget without evicting valid state', async () => {
    const store = fixture.store();
    expect(
      await store.putState({
        tenantId: fixture.tenantB,
        stateHash: hash(),
        encryptedVerifier: ciphertext,
        expiresAt: Date.now() + 660_000,
      }),
    ).toBe(false);
    const stateHashes = Array.from({ length: 127 }, () => hash());
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".identity_oauth_states(tenant_id,app_namespace,github_app_id,state_hash,encrypted_verifier,expires_at) SELECT $1,'review',8001,unnest($2::text[]),$3,statement_timestamp()+interval '1 minute'`,
      [fixture.tenantB, stateHashes, ciphertext],
    );
    const last = await Promise.all(
      Array.from({ length: 2 }, () =>
        store.putState({
          tenantId: fixture.tenantB,
          stateHash: hash(),
          encryptedVerifier: ciphertext,
          expiresAt: Date.now() + 60_000,
        }),
      ),
    );
    expect(last.sort()).toEqual([false, true]);
    expect(await store.consumeState(fixture.tenantB, stateHashes[0]!)).not.toBeNull();
    await fixture.admin.query(
      `DELETE FROM "${fixture.schema}".identity_oauth_states WHERE tenant_id=$1`,
      [fixture.tenantB],
    );
  });

  it('consumes expired state once without returning its verifier', async () => {
    const store = fixture.store(),
      stateHash = hash();
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".identity_oauth_states(tenant_id,app_namespace,github_app_id,state_hash,encrypted_verifier,created_at,expires_at) VALUES($1,'review',8001,$2,$3,statement_timestamp()-interval '2 minutes',statement_timestamp()-interval '1 minute')`,
      [fixture.tenantA, stateHash, ciphertext],
    );
    expect(await store.consumeState(fixture.tenantA, stateHash)).toBeNull();
    const count = await fixture.admin.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "${fixture.schema}".identity_oauth_states WHERE state_hash=$1`,
      [stateHash],
    );
    expect(count.rows[0]!.count).toBe('0');
  });

  it('uses current membership and app binding while keeping the privilege fingerprint repo-independent', async () => {
    const store = fixture.store();
    const basic = await store.member({ tenantId: fixture.tenantA, githubUserId: '1001' });
    const withRepo = await store.member({
      tenantId: fixture.tenantA,
      githubUserId: '1001',
      repositoryId: fixture.repositoryA,
    });
    expect(withRepo?.fingerprint).toBe(basic?.fingerprint);
    expect(withRepo?.roleKeys).toEqual(['read_only_observer']);
    expect(withRepo?.repository).toMatchObject({
      id: fixture.repositoryA,
      githubRepoId: '101',
      fullName: 'tenant-a/repo-a',
    });
    const foreign = await store.member({
      tenantId: fixture.tenantA,
      githubUserId: '1001',
      repositoryId: fixture.repositoryB,
    });
    expect(foreign?.memberId).toBe(fixture.memberA);
    expect(foreign?.repository).toBeUndefined();
    expect(await store.member({ tenantId: fixture.tenantB, githubUserId: '1001' })).toBeNull();
    await fixture.admin.query(
      `UPDATE "${fixture.schema}".installations SET suspended_at=statement_timestamp() WHERE id=$1`,
      [fixture.installationA],
    );
    try {
      expect(
        (
          await store.member({
            tenantId: fixture.tenantA,
            githubUserId: '1001',
            repositoryId: fixture.repositoryA,
          })
        )?.repository,
      ).toBeUndefined();
    } finally {
      await fixture.admin.query(
        `UPDATE "${fixture.schema}".installations SET suspended_at=NULL WHERE id=$1`,
        [fixture.installationA],
      );
    }
  });

  it('commits encrypted session identity, converges exact retry, rejects forgery/conflict and app/tenant replay', async () => {
    const store = fixture.store(),
      input = await makeSession();
    expect(await store.createSession(input)).toBe(true);
    expect(await store.createSession(input)).toBe(true);
    expect(await store.createSession({ ...input, login: 'different' })).toBe(false);
    expect(
      await store.createSession({
        ...input,
        id: randomUUID(),
        sessionHash: hash(),
        githubUserId: '2002',
      }),
    ).toBe(false);
    expect(await store.session(fixture.tenantB, input.sessionHash)).toBeNull();
    expect(
      await fixture
        .store({ appNamespace: 'planner', githubAppId: '8002' })
        .session(fixture.tenantA, input.sessionHash),
    ).toBeNull();
    expect(await store.session(fixture.tenantA, input.sessionHash)).toMatchObject({
      id: input.id,
      githubUserId: '1001',
      encryptedToken: ciphertext,
      csrfHash: input.csrfHash,
    });
    const raw = await fixture.admin.query<{ encrypted_token: string }>(
      `SELECT encrypted_token FROM "${fixture.schema}".identity_sessions WHERE id=$1`,
      [input.id],
    );
    expect(raw.rows[0]!.encrypted_token).toBe(ciphertext);
  });

  it('caps active sessions without evicting an existing valid login', async () => {
    const store = fixture.store();
    await fixture.admin.query(
      `DELETE FROM "${fixture.schema}".identity_sessions WHERE tenant_id=$1 AND member_id=$2`,
      [fixture.tenantA, fixture.memberA],
    );
    const base = await makeSession();
    const inputs = Array.from({ length: 16 }, () => ({
      ...base,
      id: randomUUID(),
      sessionHash: hash(),
      csrfHash: hash(),
    }));
    const rows = inputs.map((input) => ({
      id: input.id,
      session_hash: input.sessionHash,
      csrf_hash: input.csrfHash,
      member_id: input.memberId,
      github_user_id: input.githubUserId,
      login: input.login,
      encrypted_token: input.encryptedToken,
      privilege_fingerprint: input.privilegeFingerprint,
      token_expires_at: new Date(input.tokenExpiresAt).toISOString(),
      absolute_expires_at: new Date(input.absoluteExpiresAt).toISOString(),
    }));
    await fixture.admin.query(
      `INSERT INTO "${fixture.schema}".identity_sessions(id,tenant_id,app_namespace,github_app_id,session_hash,csrf_hash,member_id,github_user_id,login,encrypted_token,privilege_fingerprint,token_expires_at,absolute_expires_at)
      SELECT x.id,$1,'review',8001,x.session_hash,x.csrf_hash,x.member_id,x.github_user_id,x.login,x.encrypted_token,x.privilege_fingerprint,x.token_expires_at,x.absolute_expires_at
      FROM jsonb_to_recordset($2::jsonb) AS x(id uuid,session_hash text,csrf_hash text,member_id uuid,github_user_id bigint,login text,encrypted_token text,privilege_fingerprint text,token_expires_at timestamptz,absolute_expires_at timestamptz)`,
      [fixture.tenantA, JSON.stringify(rows)],
    );
    expect(await store.createSession(await makeSession())).toBe(false);
    expect(await store.createSession(inputs[0]!)).toBe(true);
    expect(await store.session(fixture.tenantA, inputs[0]!.sessionHash)).not.toBeNull();
    await fixture.admin.query(
      `DELETE FROM "${fixture.schema}".identity_sessions WHERE tenant_id=$1 AND member_id=$2`,
      [fixture.tenantA, fixture.memberA],
    );
  });

  it('rotates session/CSRF hash with compare-and-swap and invalidates the old secret', async () => {
    const store = fixture.store(),
      input = await makeSession();
    await store.createSession(input);
    const newHash = hash(),
      newCsrf = hash();
    expect(
      await store.refreshSession({
        tenantId: input.tenantId,
        sessionHash: input.sessionHash,
        newSessionHash: newHash,
        newCsrfHash: newCsrf,
        expectedPrivilegeFingerprint: hash(),
        privilegeFingerprint: hash(),
      }),
    ).toBe(false);
    expect(
      await store.refreshSession({
        tenantId: input.tenantId,
        sessionHash: input.sessionHash,
        newSessionHash: newHash,
        newCsrfHash: newCsrf,
        expectedPrivilegeFingerprint: input.privilegeFingerprint,
        privilegeFingerprint: hash(),
      }),
    ).toBe(true);
    expect(await store.session(input.tenantId, input.sessionHash)).toBeNull();
    expect(await store.session(input.tenantId, newHash)).toMatchObject({ csrfHash: newCsrf });
    await store.revokeSession(input.tenantId, newHash);
    expect(await store.session(input.tenantId, newHash)).toBeNull();
    await store.revokeSession(input.tenantId, newHash);
  });

  it('changes the fingerprint on revoke/regrant even when the role key stays the same', async () => {
    const store = fixture.store(),
      before = await store.member({ tenantId: fixture.tenantA, githubUserId: '1001' });
    const grant = await fixture.admin.query<{ role_id: string }>(
      `DELETE FROM "${fixture.schema}".member_roles WHERE tenant_id=$1 AND member_id=$2 RETURNING role_id`,
      [fixture.tenantA, fixture.memberA],
    );
    try {
      expect(
        (await store.member({ tenantId: fixture.tenantA, githubUserId: '1001' }))?.fingerprint,
      ).not.toBe(before?.fingerprint);
    } finally {
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".member_roles(tenant_id,member_id,role_id) VALUES($1,$2,$3)`,
        [fixture.tenantA, fixture.memberA, grant.rows[0]!.role_id],
      );
    }
    const after = await store.member({ tenantId: fixture.tenantA, githubUserId: '1001' });
    expect(after?.roleKeys).toEqual(before?.roleKeys);
    expect(after?.fingerprint).not.toBe(before?.fingerprint);
  });

  it('enforces inactivity, token and absolute expiries using database time', async () => {
    const store = fixture.store();
    for (const kind of ['idle', 'token', 'absolute'] as const) {
      const input = await makeSession();
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".identity_sessions(id,tenant_id,app_namespace,github_app_id,session_hash,csrf_hash,member_id,github_user_id,login,encrypted_token,privilege_fingerprint,created_at,last_seen_at,token_expires_at,absolute_expires_at)
        VALUES($1,$2,'review',8001,$3,$4,$5,1001,'alice',$6,$7,statement_timestamp()-interval '1 hour',statement_timestamp()-($8::text || ' minutes')::interval,statement_timestamp()+($9::text || ' minutes')::interval,statement_timestamp()+($10::text || ' minutes')::interval)`,
        [
          input.id,
          input.tenantId,
          input.sessionHash,
          input.csrfHash,
          input.memberId,
          ciphertext,
          input.privilegeFingerprint,
          kind === 'idle' ? '31' : '2',
          kind === 'token' ? '-1' : '30',
          kind === 'absolute' || kind === 'token' ? '-1' : '20',
        ],
      );
      expect(await store.session(input.tenantId, input.sessionHash)).toBeNull();
      expect(
        await store.beginPermissionRefresh!({
          tenantId: input.tenantId,
          sessionHash: input.sessionHash,
          githubUserId: input.githubUserId,
        }),
      ).toBeNull();
      expect(
        await store.refreshSession({
          tenantId: input.tenantId,
          sessionHash: input.sessionHash,
          newSessionHash: hash(),
          newCsrfHash: hash(),
          expectedPrivilegeFingerprint: input.privilegeFingerprint,
          privilegeFingerprint: input.privilegeFingerprint,
        }),
      ).toBe(false);
    }
  });

  it('cleans bounded expired and idle rows without touching live or foreign data and safely retries', async () => {
    const owned = await startIdentitySessionFixture();
    const store = owned.store();
    const sessions = Array.from({ length: 6 }, () => randomUUID());
    const states = Array.from({ length: 4 }, () => hash());
    try {
      // Four rows for tenant A/review: idle, token-expired, absolute-expired, live.
      // Two expired rows belong to another tenant or another app.
      for (const [index, kind] of [
        'idle',
        'token',
        'absolute',
        'live',
        'foreignTenant',
        'foreignApp',
      ].entries()) {
        const otherTenant = kind === 'foreignTenant';
        const otherApp = kind === 'foreignApp';
        await owned.admin.query(
          `INSERT INTO "${owned.schema}".identity_sessions(id,tenant_id,app_namespace,github_app_id,session_hash,csrf_hash,member_id,github_user_id,login,encrypted_token,privilege_fingerprint,created_at,last_seen_at,token_expires_at,absolute_expires_at)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,'fixture',$9,$10,statement_timestamp()-interval '1 hour',statement_timestamp()-($11::text || ' minutes')::interval,statement_timestamp()+($12::text || ' minutes')::interval,statement_timestamp()+($13::text || ' minutes')::interval)`,
          [
            sessions[index],
            otherTenant ? owned.tenantB : owned.tenantA,
            otherApp ? 'planner' : 'review',
            otherApp ? 8002 : 8001,
            hash(),
            hash(),
            otherTenant ? owned.memberB : owned.memberA,
            otherTenant ? 2002 : 1001,
            ciphertext,
            hash(),
            ['idle', 'foreignTenant', 'foreignApp'].includes(kind) ? '31' : '2',
            kind === 'token' ? '-1' : '30',
            kind === 'token' || kind === 'absolute' ? '-1' : '20',
          ],
        );
      }
      for (const [index, kind] of ['expired', 'live', 'foreignTenant', 'foreignApp'].entries()) {
        await owned.admin.query(
          `INSERT INTO "${owned.schema}".identity_oauth_states(tenant_id,app_namespace,github_app_id,state_hash,encrypted_verifier,created_at,expires_at) VALUES($1,$2,$3,$4,$5,statement_timestamp()-interval '2 minutes',statement_timestamp()+($6::text || ' minutes')::interval)`,
          [
            kind === 'foreignTenant' ? owned.tenantB : owned.tenantA,
            kind === 'foreignApp' ? 'planner' : 'review',
            kind === 'foreignApp' ? 8002 : 8001,
            states[index],
            ciphertext,
            kind === 'live' ? '1' : '-1',
          ],
        );
      }
      const auditId = randomUUID();
      await owned.admin.query(
        `INSERT INTO "${owned.schema}".security_audit_events(id,actor_status,action,scope,reason) VALUES($1,'unresolved','session','unknown','unauthenticated')`,
        [auditId],
      );
      const aborted = new AbortController();
      aborted.abort();
      await expect(store.cleanupExpired(owned.tenantA, 1, aborted.signal)).rejects.toThrow(
        'Identity session unavailable',
      );
      await owned.admin.query(
        `REVOKE DELETE ON "${owned.schema}".identity_sessions FROM identity_service`,
      );
      try {
        await expect(store.cleanupExpired(owned.tenantA, 1)).rejects.toThrow(
          'Identity session unavailable',
        );
      } finally {
        await owned.admin.query(
          `GRANT DELETE ON "${owned.schema}".identity_sessions TO identity_service`,
        );
      }
      // Fail after session deletion starts: the state-table lock causes timeout,
      // and the transaction must roll back the session deletion too.
      const lock = await owned.admin.connect();
      try {
        await lock.query('BEGIN');
        await lock.query(
          `LOCK TABLE "${owned.schema}".identity_oauth_states IN ACCESS EXCLUSIVE MODE`,
        );
        await expect(store.cleanupExpired(owned.tenantA, 1)).rejects.toThrow(
          'Identity session unavailable',
        );
      } finally {
        await lock.query('ROLLBACK');
        lock.release();
      }
      expect(
        (
          await owned.admin.query(
            `SELECT count(*)::int AS count FROM "${owned.schema}".identity_sessions`,
          )
        ).rows[0]?.count,
      ).toBe(6);
      expect(await store.cleanupExpired(owned.tenantA, 1)).toEqual({ sessions: 1, states: 1 });
      expect(await store.cleanupExpired(owned.tenantA, 1)).toEqual({ sessions: 1, states: 0 });
      expect(await store.cleanupExpired(owned.tenantA, 1)).toEqual({ sessions: 1, states: 0 });
      expect(await store.cleanupExpired(owned.tenantA, 1)).toEqual({ sessions: 0, states: 0 });
      const remainingSessions = await owned.admin.query(
        `SELECT id FROM "${owned.schema}".identity_sessions ORDER BY id`,
      );
      expect(remainingSessions.rows.map((row) => row.id).sort()).toEqual(sessions.slice(3).sort());
      const remainingStates = await owned.admin.query(
        `SELECT state_hash FROM "${owned.schema}".identity_oauth_states ORDER BY state_hash`,
      );
      expect(remainingStates.rows.map((row) => row.state_hash).sort()).toEqual(
        states.slice(1).sort(),
      );
      expect(
        (
          await owned.admin.query(
            `SELECT count(*)::int AS count FROM "${owned.schema}".security_audit_events WHERE id=$1`,
            [auditId],
          )
        ).rows[0]?.count,
      ).toBe(1);
      await expect(
        owned.admin.query(`DELETE FROM "${owned.schema}".security_audit_events WHERE id=$1`, [
          auditId,
        ]),
      ).rejects.toThrow('append-only');
    } finally {
      await owned.close();
    }
  }, 30_000);

  it('denies review metadata on suspension with a current permission snapshot and checks identity', async () => {
    const store = fixture.store(),
      input = await makeSession();
    await store.createSession(input);
    const seeded = await fixture.seedReview();
    const request = {
      tenantId: input.tenantId,
      sessionHash: input.sessionHash,
      githubUserId: '1001',
      repositoryId: fixture.repositoryA,
      githubRepoId: '101',
      fullName: 'tenant-a/repo-a',
    };
    const scope = {
      tenantId: input.tenantId,
      sessionHash: input.sessionHash,
      githubUserId: input.githubUserId,
    };
    expect(await store.reviews(request)).toEqual({ allowed: false, reviews: [] });
    const refresh = await store.beginPermissionRefresh!(scope);
    expect(
      await store.completePermissionRefresh!({
        ...scope,
        refreshId: refresh!.refreshId,
        repositories: refresh!.repositories,
      }),
    ).toBe(true);
    expect(await store.reviews(request)).toEqual({
      allowed: true,
      reviews: [{ id: seeded.runId, headSha: seeded.headSha, status: 'admitted', decision: null }],
    });
    // Keep the permission snapshot current; only installation suspension changes.
    await fixture.admin.query(
      `UPDATE "${fixture.schema}".installations SET suspended_at=statement_timestamp() WHERE id=$1`,
      [fixture.installationA],
    );
    try {
      expect(await store.reviews(request)).toEqual({ allowed: false, reviews: [] });
    } finally {
      await fixture.admin.query(
        `UPDATE "${fixture.schema}".installations SET suspended_at=NULL WHERE id=$1`,
        [fixture.installationA],
      );
    }
    expect((await store.reviews(request)).allowed).toBe(true);
    // An earlier authorization cannot survive a failed subsequent refresh.
    const nextRefresh = await store.beginPermissionRefresh!(scope);
    expect(await store.reviews(request)).toEqual({ allowed: false, reviews: [] });
    expect(
      await store.completePermissionRefresh!({
        ...scope,
        refreshId: nextRefresh!.refreshId,
        repositories: nextRefresh!.repositories,
      }),
    ).toBe(true);
    await fixture.admin.query(
      `UPDATE "${fixture.schema}".identity_sessions SET permission_observed_at=statement_timestamp()-interval '5 minutes' WHERE id=$1`,
      [input.id],
    );
    expect(await store.reviews(request)).toEqual({ allowed: false, reviews: [] });
    const currentRefresh = await store.beginPermissionRefresh!(scope);
    expect(
      await store.completePermissionRefresh!({
        ...scope,
        refreshId: currentRefresh!.refreshId,
        repositories: currentRefresh!.repositories,
      }),
    ).toBe(true);
    for (const changed of [
      { githubUserId: '2002' },
      { githubRepoId: '202' },
      { fullName: 'tenant-b/repo-b' },
      { repositoryId: fixture.repositoryB },
      { sessionHash: hash() },
    ])
      expect(await store.reviews({ ...request, ...changed })).toEqual({
        allowed: false,
        reviews: [],
      });
    await fixture.admin.query(
      `UPDATE "${fixture.schema}".repositories SET archived=true WHERE id=$1`,
      [fixture.repositoryA],
    );
    try {
      expect(await store.reviews(request)).toEqual({ allowed: false, reviews: [] });
    } finally {
      await fixture.admin.query(
        `UPDATE "${fixture.schema}".repositories SET archived=false WHERE id=$1`,
        [fixture.repositoryA],
      );
    }
    expect((await store.reviews(request)).allowed).toBe(true);
    const grant = await fixture.admin.query<{ role_id: string }>(
      `DELETE FROM "${fixture.schema}".member_roles WHERE tenant_id=$1 AND member_id=$2 RETURNING role_id`,
      [fixture.tenantA, fixture.memberA],
    );
    try {
      expect(await store.reviews(request)).toEqual({ allowed: false, reviews: [] });
    } finally {
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".member_roles(tenant_id,member_id,role_id) VALUES($1,$2,$3)`,
        [fixture.tenantA, fixture.memberA, grant.rows[0]!.role_id],
      );
    }
    // Re-granting the same role cannot restore the previous membership fingerprint.
    expect(await store.reviews(request)).toEqual({ allowed: false, reviews: [] });
  });

  it('only exposes validated routing to an explicitly opted-in, narrowly granted store', async () => {
    const isolated = await startIdentitySessionFixture();
    try {
      const defaultStore = isolated.store();
      const input = await makeSession(isolated.tenantA, defaultStore);
      await defaultStore.createSession(input);
      const scope = {
        tenantId: input.tenantId,
        sessionHash: input.sessionHash,
        githubUserId: input.githubUserId,
      };
      const refresh = await defaultStore.beginPermissionRefresh!(scope);
      await defaultStore.completePermissionRefresh!({
        ...scope,
        refreshId: refresh!.refreshId,
        repositories: refresh!.repositories,
      });
      const recorded = await isolated.seedReview();
      const missing = await isolated.seedReview(
        isolated.tenantA,
        isolated.repositoryA,
        'b'.repeat(40),
      );
      const model = randomUUID(),
        connection = randomUUID();
      await isolated.admin.query(
        `INSERT INTO "${isolated.schema}".provider_connection_versions (tenant_id,id,version,provider_id,endpoint_origin,vault_reference) VALUES ($1,$2,1,'mock','mock://local','vault://test/mock')`,
        [isolated.tenantA, connection],
      );
      await isolated.admin.query(
        `INSERT INTO "${isolated.schema}".model_registry_versions (tenant_id,id,version,connection_id,connection_version,model_alias,streaming,structured_output,context_window,max_output_tokens,prompt_compatibility) VALUES ($1,$2,1,$3,1,'test',true,false,100,10,'plain-text/v1')`,
        [isolated.tenantA, model, connection],
      );
      const decision = {
        tableVersion: 'v1',
        mandatoryAgents: ['a'],
        selectedAgents: ['a'],
        depth: 1,
        justification: 'approved',
      };
      await isolated.admin.query(
        `INSERT INTO "${isolated.schema}".review_run_routing (tenant_id,review_run_id,snapshot_id,head_sha,input_digest,floor_depth,model_id,model_version,decision) VALUES ($1,$2,$3,$4,$5,1,$6,1,$7::jsonb)`,
        [
          isolated.tenantA,
          recorded.runId,
          recorded.snapshotId,
          recorded.headSha,
          'd'.repeat(64),
          model,
          JSON.stringify(decision),
        ],
      );
      const request = {
        ...scope,
        repositoryId: isolated.repositoryA,
        githubRepoId: '101',
        fullName: 'tenant-a/repo-a',
      };
      const opted = isolated.store({ includeRouting: true });
      await expect(opted.reviews(request)).rejects.toThrow('Identity session unavailable');
      const columns = 'tenant_id,review_run_id,head_sha,snapshot_id,decision,floor_depth';
      await isolated.admin.query(
        `GRANT SELECT (${columns}) ON "${isolated.schema}".review_run_routing TO identity_service`,
      );
      try {
        await expect(defaultStore.reviews(request)).rejects.toThrow('Identity session unavailable');
        const result = await opted.reviews(request);
        expect(result.allowed).toBe(true);
        expect(result.reviews.find((r) => r.id === recorded.runId)?.routing).toEqual(decision);
        expect(result.reviews.find((r) => r.id === missing.runId)?.routing).toBeNull();
        expect(await opted.reviews({ ...request, repositoryId: isolated.repositoryB })).toEqual({
          allowed: false,
          reviews: [],
        });
        await isolated.admin.query(
          `GRANT SELECT (input_digest) ON "${isolated.schema}".review_run_routing TO identity_service`,
        );
        try {
          await expect(opted.reviews(request)).rejects.toThrow('Identity session unavailable');
        } finally {
          await isolated.admin.query(
            `REVOKE SELECT (input_digest) ON "${isolated.schema}".review_run_routing FROM identity_service`,
          );
        }
      } finally {
        await isolated.admin.query(
          `REVOKE SELECT (${columns}) ON "${isolated.schema}".review_run_routing FROM identity_service`,
        );
      }
    } finally {
      await isolated.close();
    }
  }, 30_000);

  it('projects PR numbers by run identity with the exact opt-in grants', async () => {
    const isolated = await startIdentitySessionFixture();
    try {
      const store = isolated.store();
      const input = await makeSession(isolated.tenantA, store);
      await store.createSession(input);
      const scope = {
        tenantId: input.tenantId,
        sessionHash: input.sessionHash,
        githubUserId: input.githubUserId,
      };
      const refresh = await store.beginPermissionRefresh!(scope);
      await store.completePermissionRefresh!({
        ...scope,
        refreshId: refresh!.refreshId,
        repositories: refresh!.repositories,
      });
      const first = await isolated.seedReview(
        isolated.tenantA,
        isolated.repositoryA,
        'c'.repeat(40),
        11,
      );
      const second = await isolated.seedReview(
        isolated.tenantA,
        isolated.repositoryA,
        'c'.repeat(40),
        12,
      );
      await isolated.admin.query(
        `UPDATE "${isolated.schema}".review_runs SET created_at=statement_timestamp()-interval '1 minute' WHERE id=$1`,
        [first.runId],
      );
      const request = {
        ...scope,
        repositoryId: isolated.repositoryA,
        githubRepoId: '101',
        fullName: 'tenant-a/repo-a',
      };
      const projected = isolated.store({ includePullRequestNumber: true });
      await expect(projected.reviews(request)).rejects.toThrow('Identity session unavailable');
      expect((await store.reviews(request)).reviews).toEqual([
        { id: second.runId, headSha: second.headSha, status: 'admitted', decision: null },
        { id: first.runId, headSha: first.headSha, status: 'admitted', decision: null },
      ]);
      const pullRequestColumns = 'id,tenant_id,repository_id,github_pr_number';
      await isolated.admin.query(
        `GRANT SELECT (${pullRequestColumns}) ON "${isolated.schema}".pull_requests TO identity_service`,
      );
      try {
        await expect(store.reviews(request)).rejects.toThrow('Identity session unavailable');
        expect(
          (await projected.reviews(request)).reviews.map((review) => review.pullRequestNumber),
        ).toEqual([12, 11]);
        expect(await projected.reviews({ ...request, repositoryId: isolated.repositoryB })).toEqual(
          {
            allowed: false,
            reviews: [],
          },
        );
        const routingColumns = 'tenant_id,review_run_id,head_sha,snapshot_id,decision,floor_depth';
        await isolated.admin.query(
          `GRANT SELECT (${routingColumns}) ON "${isolated.schema}".review_run_routing TO identity_service`,
        );
        try {
          const both = isolated.store({ includePullRequestNumber: true, includeRouting: true });
          expect(
            (await both.reviews(request)).reviews.map((review) => [
              review.pullRequestNumber,
              review.routing,
            ]),
          ).toEqual([
            [12, null],
            [11, null],
          ]);
          await isolated.admin.query(
            `UPDATE "${isolated.schema}".identity_sessions SET permission_observed_at=statement_timestamp()-interval '5 minutes' WHERE id=$1`,
            [input.id],
          );
          expect(await both.reviews(request)).toEqual({ allowed: false, reviews: [] });
        } finally {
          await isolated.admin.query(
            `REVOKE SELECT (${routingColumns}) ON "${isolated.schema}".review_run_routing FROM identity_service`,
          );
        }
        await isolated.admin.query(
          `GRANT SELECT (title) ON "${isolated.schema}".pull_requests TO identity_service`,
        );
        try {
          await expect(projected.reviews(request)).rejects.toThrow('Identity session unavailable');
        } finally {
          await isolated.admin.query(
            `REVOKE SELECT (title) ON "${isolated.schema}".pull_requests FROM identity_service`,
          );
        }
      } finally {
        await isolated.admin.query(
          `REVOKE SELECT (${pullRequestColumns}) ON "${isolated.schema}".pull_requests FROM identity_service`,
        );
      }
    } finally {
      await isolated.close();
    }
  }, 30_000);

  it('refuses extra read/write and column-only grants, including broad session UPDATE', async () => {
    const store = fixture.store();
    for (const privilege of [
      'UPDATE (login) ON members',
      'SELECT (diff) ON commit_snapshots',
      'UPDATE ON identity_sessions',
    ]) {
      const [grant, table] = privilege.split(' ON ');
      await fixture.admin.query(
        `GRANT ${grant} ON "${fixture.schema}".${table} TO identity_service`,
      );
      try {
        await expect(
          store.member({ tenantId: fixture.tenantA, githubUserId: '1001' }),
        ).rejects.toThrow('Identity session unavailable');
      } finally {
        await fixture.admin.query(
          `REVOKE ${grant} ON "${fixture.schema}".${table} FROM identity_service`,
        );
      }
    }
    // Restore only the allowed column grants after the table UPDATE revocation.
    await fixture.admin.query(
      `GRANT UPDATE(session_hash,csrf_hash,privilege_fingerprint,last_seen_at,permission_refresh_id,permission_observed_at,permission_repositories) ON "${fixture.schema}".identity_sessions TO identity_service`,
    );
    expect(
      (await store.member({ tenantId: fixture.tenantA, githubUserId: '1001' }))?.memberId,
    ).toBe(fixture.memberA);
  });

  it('cancels a real blocked session update and never acknowledges or retains rotation', async () => {
    const store = fixture.store(),
      input = await makeSession();
    await store.createSession(input);
    const lock = await fixture.admin.connect();
    const controller = new AbortController(),
      newSessionHash = hash();
    try {
      await lock.query('BEGIN');
      await lock.query(
        `SELECT id FROM "${fixture.schema}".identity_sessions WHERE id=$1 FOR UPDATE`,
        [input.id],
      );
      const pending = store.refreshSession(
        {
          tenantId: input.tenantId,
          sessionHash: input.sessionHash,
          newSessionHash,
          newCsrfHash: hash(),
          expectedPrivilegeFingerprint: input.privilegeFingerprint,
          privilegeFingerprint: input.privilegeFingerprint,
        },
        controller.signal,
      );
      // Attach the rejection immediately; wait for a real lock waiter, not an assumed delay.
      const result = pending.then(
        () => 'unexpected_success',
        () => 'unavailable',
      );
      const deadline = Date.now() + 2000;
      let blocked = false;
      while (Date.now() < deadline) {
        const activity = await fixture.admin.query<{ blocked: boolean }>(
          `SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE usename='identity_service' AND wait_event_type='Lock' AND query LIKE 'UPDATE identity_sessions%') AS blocked`,
        );
        if (activity.rows[0]!.blocked) {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      controller.abort();
      expect(await result).toBe('unavailable');
    } finally {
      controller.abort();
      await lock.query('ROLLBACK');
      lock.release();
    }
    expect(await store.session(input.tenantId, newSessionHash)).toBeNull();
    expect(await store.session(input.tenantId, input.sessionHash)).not.toBeNull();
  });

  it('enforces RLS and immutable identity through the actual login, and handles cancellation/close safely', async () => {
    const input = await makeSession();
    const store = fixture.store();
    await store.createSession(input);
    const raw = new Pool({ connectionString: fixture.sessionOptions.connectionString });
    try {
      const client = await raw.connect();
      try {
        await expect(
          client.query(`SELECT id FROM "${fixture.schema}".identity_sessions`),
        ).rejects.toMatchObject({ code: '42501' });
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path=pg_catalog,"${fixture.schema}",pg_temp`);
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [fixture.tenantB]);
        expect(
          (await client.query('SELECT id FROM identity_sessions WHERE id=$1', [input.id])).rows,
        ).toEqual([]);
        await client.query('ROLLBACK');
        await client.query('BEGIN');
        await client.query(`SET LOCAL search_path=pg_catalog,"${fixture.schema}",pg_temp`);
        await client.query("SELECT set_config('app.tenant_id',$1,true)", [fixture.tenantA]);
        await expect(
          client.query(
            `INSERT INTO identity_oauth_states(tenant_id,app_namespace,github_app_id,state_hash,encrypted_verifier,expires_at) VALUES($1,'review',8001,$2,$3,statement_timestamp()+interval '1 minute')`,
            [fixture.tenantB, hash(), ciphertext],
          ),
        ).rejects.toMatchObject({ code: '42501' });
        await client.query('ROLLBACK');
        await expect(
          client.query(`UPDATE "${fixture.schema}".members SET login='spoofed' WHERE id=$1`, [
            fixture.memberA,
          ]),
        ).rejects.toMatchObject({ code: '42501' });
      } finally {
        client.release();
      }
    } finally {
      await raw.end();
    }
    await expect(
      fixture.admin.query(
        `UPDATE "${fixture.schema}".identity_sessions SET github_user_id=2002 WHERE id=$1`,
        [input.id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    const aborted = new AbortController();
    aborted.abort();
    await expect(store.consumeState(fixture.tenantA, hash(), aborted.signal)).rejects.toThrow(
      'Identity session unavailable',
    );
    await store.close();
    await expect(store.session(input.tenantId, input.sessionHash)).rejects.toThrow(
      'Identity session unavailable',
    );
  });
});
