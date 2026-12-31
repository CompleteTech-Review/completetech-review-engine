import { isDeepStrictEqual } from 'node:util';
import type { TenantDatabase } from '@ctr/db';
import { describe, expect, it, vi } from 'vitest';
import {
  handoffPolicyEdit,
  type PolicyEditAuthority,
  type PolicyEditRequest,
} from '../src/policy-edit-handoff.js';

const tenantId = '10000000-0000-4000-8000-000000000001';
const requestId = '20000000-0000-4000-8000-000000000002';
const baseSha = 'a'.repeat(40);
const repositoryId = 'repo-42';
const target = { tenantId, repositoryId, expectedBaseSha: baseSha, expectedOverrideRevision: 'v3' };
const fileEdit = {
  ...target,
  choice: 'pull-request',
  configuration: {
    schemaVersion: 1,
    agents: ['security', 'new-agent'],
    customInstructions: 'private draft instructions',
    thresholds: { minimumConfidence: 0.85 },
  },
};
const overrideEdit = {
  ...target,
  choice: 'server-override',
  configuration: {
    agents: ['security', 'new-agent', 'new-agent'],
    thresholds: {
      minimumConfidence: 0.85,
      requireVerifier: false,
      maxInlineComments: 3,
      allowedProviders: ['beta', 'alpha'],
    },
  },
};

function trusted(): PolicyEditAuthority {
  return {
    verified: true,
    actor: { type: 'user', id: 'github:42' },
    tenantId,
    repositoryId,
    requestId,
    permissions: { 'pull-request': true, 'server-override': true },
    allowedChoices: ['pull-request', 'server-override'],
    baseSha,
    overrideRevision: 'v3',
    inheritedLayers: [
      {
        scope: 'organization',
        version: 'org-1',
        values: { minimumConfidence: 0.8, requireVerifier: true, mandatoryAgents: ['security'] },
      },
    ],
    currentFile: {
      schemaVersion: 1,
      agents: ['security', 'file-agent'],
      thresholds: { minimumConfidence: 0.9, allowedProviders: ['alpha', 'beta'] },
      customInstructions: 'private base instructions',
    },
  };
}

// Exercise the real writer. Serialize synthetic transactions and expose only committed rows.
function fixture(options: { fail?: 'insert' | 'commit'; beforeCommit?: () => Promise<void> } = {}) {
  const rows = new Map<unknown, unknown[]>();
  const tenants: string[] = [];
  let tail = Promise.resolve();
  const database: TenantDatabase = {
    close: vi.fn(),
    transaction(tenant, operation) {
      tenants.push(tenant);
      const pending = tail.then(async () => {
        const staged = new Map(rows);
        const result = await operation({
          async query(sql, values = []) {
            if (sql.startsWith('SET LOCAL')) return { rows: [] } as never;
            const [id, owner] = values;
            if (tenant !== owner) throw new Error('foreign tenant');
            if (sql.includes('INSERT INTO audit_events')) {
              if (options.fail === 'insert') throw new Error('internal insert error');
              if (!staged.has(id)) staged.set(id, values);
              return { rows: [] } as never;
            }
            if (sql.includes('AS matches')) {
              const stored = staged.get(id);
              const matches = isDeepStrictEqual(stored, values);
              return { rows: stored?.[1] === tenant ? [{ matches }] : [] } as never;
            }
            throw new Error('unexpected query');
          },
        });
        await options.beforeCommit?.();
        if (options.fail === 'commit') throw new Error('unconfirmed commit');
        for (const [id, row] of staged) rows.set(id, row);
        return result;
      });
      tail = pending.then(
        () => undefined,
        () => undefined,
      );
      return pending;
    },
  };
  const run = (request: PolicyEditRequest, authority: PolicyEditAuthority | null = trusted()) =>
    handoffPolicyEdit(request, { database, resolve: async () => authority });
  return { database, rows, tenants, run };
}

describe('repository policy edit preparation', () => {
  it('binds a validated file proposal and a minimal preparation event to trusted scope', async () => {
    const { run, tenants, rows } = fixture();
    const request = {
      ...fileEdit,
      actor: { id: 'impostor' },
      requestId: tenantId,
      baseSha: 'spoof',
    };
    expect(await run(request)).toEqual({
      status: 'prepared',
      tenantId,
      repositoryId,
      requestId,
      baseSha,
      overrideRevision: 'v3',
      proposal: {
        choice: 'pull-request',
        path: '.github/multi-agent-review.yml',
        configuration: fileEdit.configuration,
      },
    });
    expect(tenants).toEqual([tenantId]);
    const row = rows.get(requestId)!;
    expect(row).toEqual([
      requestId,
      tenantId,
      'user',
      'github:42',
      null,
      'configuration.policy_edit_prepared',
      'repository',
      'repository',
      repositoryId,
      baseSha,
      expect.any(String),
      requestId,
    ]);
    expect(JSON.parse(String(row[10]))).toEqual({
      choice: 'pull-request',
      conflict_count: 0,
      proposal_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it('returns only additions and stricter fields, retaining file and inherited floors with reasons', async () => {
    const { run, rows } = fixture();
    const spoof = {
      ...overrideEdit,
      currentFile: { schemaVersion: 1 },
      inheritedLayers: [],
    };
    const result = await run(spoof);
    expect(result).toMatchObject({
      status: 'prepared',
      baseSha,
      overrideRevision: 'v3',
      proposal: {
        choice: 'server-override',
        values: {
          minimumConfidence: 0.9,
          requireVerifier: true,
          maxInlineComments: 3,
          mandatoryAgents: ['security', 'file-agent', 'new-agent'],
        },
        conflicts: [
          { field: 'minimumConfidence', baseValue: 0.9, serverValue: 0.85, effectiveValue: 0.9 },
          { field: 'requireVerifier', baseValue: true, serverValue: false, effectiveValue: true },
        ],
      },
    });
    if (result.status !== 'prepared' || result.proposal.choice !== 'server-override')
      throw new Error();
    expect(result.proposal.override).toEqual({
      agents: ['new-agent'],
      thresholds: { maxInlineComments: 3 },
    });
    expect(result.proposal).not.toHaveProperty('configuration');
    const row = rows.get(requestId)!;
    expect(row).toEqual([
      requestId,
      tenantId,
      'user',
      'github:42',
      null,
      'override.policy_edit_prepared',
      'repository',
      'repository',
      repositoryId,
      baseSha,
      expect.any(String),
      requestId,
    ]);
    expect(JSON.parse(String(row[10]))).toEqual({
      choice: 'server-override',
      conflict_count: 2,
      proposal_sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
  });

  it('prepares a first override with a stricter provider set and rejects a later revision under the same ID', async () => {
    const { run, rows } = fixture();
    const request = {
      ...overrideEdit,
      expectedOverrideRevision: null,
      configuration: { thresholds: { allowedProviders: [], requireVerifier: true } },
    };
    const authority = { ...trusted(), overrideRevision: null };
    const first = await run(request, authority);
    if (first.status !== 'prepared' || first.proposal.choice !== 'server-override')
      throw new Error();
    expect(first.proposal.override).toEqual({ thresholds: { allowedProviders: [] } });
    expect(first.proposal.conflicts).toEqual([]);
    expect(await run(request, authority)).toEqual(first);
    expect(await run({ ...request, expectedOverrideRevision: 'v3' })).toEqual({
      status: 'unavailable',
    });
    expect(rows.size).toBe(1);
  });

  it('preserves explicit conflicts even when no tightening remains', async () => {
    const { run } = fixture();
    const result = await run({
      ...overrideEdit,
      configuration: { thresholds: { maxInlineComments: 12 } },
    });
    if (result.status !== 'prepared' || result.proposal.choice !== 'server-override')
      throw new Error();
    expect(result.proposal.override).toEqual({});
    expect(result.proposal.conflicts).toEqual([
      { field: 'maxInlineComments', baseValue: 10, serverValue: 12, effectiveValue: 10 },
    ]);
  });

  it.each([fileEdit, overrideEdit])(
    'requires both permission and policy for $choice',
    async (edit) => {
      const { run, tenants } = fixture();
      const spoof = { ...edit, ...trusted(), expectedBaseSha: baseSha };
      const other = edit.choice === 'pull-request' ? 'server-override' : 'pull-request';
      expect(
        await run(spoof, {
          ...trusted(),
          permissions: { ...trusted().permissions, [edit.choice]: false },
        }),
      ).toEqual({ status: 'denied' });
      expect(await run(spoof, { ...trusted(), allowedChoices: [other] })).toEqual({
        status: 'denied',
      });
      expect(tenants).toEqual([]);
    },
  );

  it('fails closed on missing or malformed authority, foreign targets and unknown modes', async () => {
    const { run, tenants, database } = fixture();
    for (const change of [
      { verified: false },
      { actor: undefined },
      { actor: { type: 'user', id: '' } },
      { tenantId: requestId },
      { repositoryId: 'repo-99' },
      { requestId: '' },
      { permissions: undefined },
      { allowedChoices: ['pull-request', 'unknown'] },
      { baseSha: 'bad' },
      { inheritedLayers: undefined },
      { overrideRevision: undefined },
      { inheritedLayers: [{ scope: 'request', version: 'v1', values: {} }] },
    ]) {
      const result = await run(fileEdit, { ...trusted(), ...change } as PolicyEditAuthority);
      expect(result).not.toHaveProperty('proposal');
    }
    expect(await run(fileEdit, null)).toEqual({ status: 'denied' });
    expect(await run({ ...fileEdit, choice: 'apply' })).toEqual({ status: 'denied' });
    expect(
      await handoffPolicyEdit(fileEdit, {
        database,
        resolve: async () => {
          throw new Error('internal');
        },
      }),
    ).toEqual({ status: 'unavailable' });
    expect(tenants).toEqual([]);
  });

  it.each([fileEdit, overrideEdit])(
    'refuses stale base and override revisions before auditing $choice',
    async (edit) => {
      const { run, tenants } = fixture();
      expect(await run(edit, { ...trusted(), baseSha: 'b'.repeat(40) })).toEqual({
        status: 'stale',
      });
      expect(await run(edit, { ...trusted(), overrideRevision: null })).toEqual({
        status: 'stale',
      });
      expect(tenants).toEqual([]);
    },
  );

  it('rejects invalid files, inherited relaxations and unsupported overrides before audit', async () => {
    const { run, tenants } = fixture();
    for (const configuration of [
      { schemaVersion: 2 },
      { schemaVersion: 1, thresholds: { minimumConfidence: 0.75 } },
    ]) {
      expect(await run({ ...fileEdit, configuration })).toEqual({ status: 'invalid' });
      expect(await run(overrideEdit, { ...trusted(), currentFile: configuration })).toEqual({
        status: 'invalid',
      });
    }
    for (const configuration of [
      { customInstructions: 'private' },
      { thresholds: { maxInlineComments: -1 } },
      { agents: [] },
    ]) {
      expect(await run({ ...overrideEdit, configuration })).toEqual({ status: 'invalid' });
    }
    expect(tenants).toEqual([]);
  });

  it('converges across concurrent equal retries, including reordered file keys', async () => {
    const { run, rows, tenants } = fixture();
    const reordered = Object.fromEntries(Object.entries(fileEdit.configuration).reverse());
    const results = await Promise.all([
      run(fileEdit),
      run({ ...fileEdit, configuration: reordered }),
    ]);
    expect(results[0]?.status).toBe('prepared');
    expect(results[1]).toEqual(results[0]);
    expect(tenants).toEqual([tenantId, tenantId]);
    expect(rows.size).toBe(1);
  });

  it('rejects reuse for changed content, choice, actor or tenant and preserves the first event', async () => {
    const { run, rows } = fixture();
    expect((await run(fileEdit)).status).toBe('prepared');
    const first = structuredClone(rows.get(requestId));
    const changed = { ...fileEdit.configuration, customInstructions: 'another draft' };
    const foreign = { ...trusted(), tenantId: requestId };
    for (const result of [
      await run({ ...fileEdit, configuration: changed }),
      await run(overrideEdit),
      await run(fileEdit, { ...trusted(), actor: { type: 'user', id: 'github:88' } }),
      await run({ ...fileEdit, tenantId: foreign.tenantId }, foreign),
    ])
      expect(result).toEqual({ status: 'unavailable' });
    expect(rows.get(requestId)).toEqual(first);
    expect(rows.size).toBe(1);
  });

  it('binds the attempted override even when the effective values and conflict count match', async () => {
    const { run, rows } = fixture();
    const changed = {
      ...overrideEdit.configuration,
      thresholds: { ...overrideEdit.configuration.thresholds, minimumConfidence: 0.81 },
    };
    const results = await Promise.all([
      run(overrideEdit),
      run({ ...overrideEdit, configuration: changed }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['prepared', 'unavailable']);
    expect(rows.size).toBe(1);
  });

  it.each(['insert', 'commit'] as const)('releases no proposal on %s failure', async (fail) => {
    const { run, rows, tenants } = fixture({ fail });
    expect(await run(fileEdit)).toEqual({ status: 'unavailable' });
    expect(await run(overrideEdit)).toEqual({ status: 'unavailable' });
    expect(tenants).toEqual([tenantId, tenantId]);
    expect(rows.size).toBe(0);
  });

  it('waits for commit and rechecks permission before releasing a proposal', async () => {
    const { database, rows } = fixture();
    const resolve = vi.fn(async () => (rows.has(requestId) ? null : trusted()));
    expect(await handoffPolicyEdit(overrideEdit, { database, resolve })).toEqual({
      status: 'denied',
    });
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(rows.size).toBe(1);
  });

  it('pins the input across resolution and withholds results if authority drifts during audit', async () => {
    const authority = trusted();
    const request = structuredClone(fileEdit);
    const { run, rows } = fixture({
      beforeCommit: async () => {
        Object.assign(authority, { overrideRevision: 'v4' });
      },
    });
    const pending = run(request, authority);
    request.configuration.schemaVersion = 2;
    expect(await pending).toEqual({ status: 'stale' });
    expect(rows.size).toBe(1);
  });
});
