import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPlannerStore, type PlannerLeaseInput } from '../src/planner-store.js';
import type { TenantDatabase } from '../src/tenant-database.js';
import { startPlannerFixture } from './support/planner-fixture.js';

const enabled = Boolean(process.env['DB_TESTS_REQUIRED'] || process.env['CTR_FIXTURE_TESTS']);

describe('planner store input boundary', () => {
  it('refuses malformed authority and operation identities without checkout', async () => {
    const transaction = vi.fn();
    const store = createPlannerStore({ transaction, close: vi.fn() } as TenantDatabase);
    for (const operation of [
      () =>
        store.putPreview({
          tenantId: 'bad',
          repositoryId: randomUUID(),
          issueNumber: 1,
          documentJson: '{}',
          contentHash: 'a'.repeat(64),
        }),
      () => store.getDraft({ tenantId: randomUUID(), repositoryId: 'bad', issueNumber: 1 }),
      () => store.loadDelivery({ tenantId: randomUUID(), referenceId: 'bad' }),
      () =>
        store.claimReceipt({
          tenantId: randomUUID(),
          receiptId: randomUUID(),
          owner: randomUUID(),
          leaseMs: 0,
        }),
      () =>
        store.beginSend({
          tenantId: randomUUID(),
          receiptId: randomUUID(),
          owner: randomUUID(),
          epoch: '9223372036854775808',
        }),
    ])
      await expect(operation()).rejects.toThrow('Planner store invalid_input');
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects accessors without disclosing their errors', async () => {
    const store = createPlannerStore({ transaction: vi.fn(), close: vi.fn() } as TenantDatabase);
    await expect(
      store.loadDelivery({
        get tenantId(): string {
          throw new Error('PRIVATE');
        },
        referenceId: randomUUID(),
      }),
    ).rejects.toThrow('Planner store invalid_input');
  });

  it('does not report a successful write when persistence rejects', async () => {
    const store = createPlannerStore({
      transaction: vi.fn().mockRejectedValue(new Error('PRIVATE_DATABASE_URL')),
      close: vi.fn(),
    } as TenantDatabase);
    await expect(
      store.getDraft({ tenantId: randomUUID(), repositoryId: randomUUID(), issueNumber: 1 }),
    ).rejects.toMatchObject({ reason: 'unavailable', message: 'Planner store unavailable' });
  });
});

describe.skipIf(!enabled)('planner store with actual checked PostgreSQL roles', () => {
  let fixture: Awaited<ReturnType<typeof startPlannerFixture>>;
  beforeAll(async () => {
    fixture = await startPlannerFixture();
  }, 30_000);
  afterAll(async () => {
    await fixture?.close();
  }, 15_000);

  async function decision(body = '/approve-plan 1 ' + 'a'.repeat(64)) {
    const binding = await fixture.seedBinding();
    const draft = await fixture.store.putPreview(fixture.previewInput(binding));
    const delivery = await fixture.seedDelivery({ binding, body });
    const result = await fixture.recordDecision(fixture.decision(delivery, draft));
    return { binding, draft, delivery, result };
  }
  async function claim(receiptId: string, tenantId: string) {
    const owner = randomUUID();
    const claimed = await fixture.store.claimReceipt({
      tenantId,
      receiptId,
      owner,
      leaseMs: 30_000,
    });
    if (claimed.mode === 'busy' || claimed.mode === 'verified')
      throw new Error('Fixture claim unavailable');
    return {
      claimed,
      lease: { tenantId, receiptId, owner, epoch: claimed.epoch } satisfies PlannerLeaseInput,
    };
  }

  it('rejects receipts inserted directly into an irreversible send state', async () => {
    const { binding, result } = await decision();
    let databaseFailure: unknown;
    await expect(
      fixture.database.transaction(binding.tenantId, async (q) => {
        try {
          await q.query(
            `INSERT INTO planner_receipts (tenant_id,session_id,attempt_id,body,body_hash,state,lease_owner,lease_until)
             SELECT tenant_id,session_id,attempt_id,body,body_hash,'sending',$3,clock_timestamp()+interval '1 minute'
             FROM planner_receipts WHERE tenant_id=$1 AND id=$2`,
            [binding.tenantId, result.receipt.id, randomUUID()],
          );
        } catch (error) {
          databaseFailure = error;
          throw error;
        }
      }),
    ).rejects.toThrow();
    expect(databaseFailure).toMatchObject({ message: 'planner receipt must begin pending' });
  });

  it('stores immutable versioned previews with exact replay and tenant isolation', async () => {
    const a = await fixture.seedBinding(),
      b = await fixture.seedBinding();
    const input = fixture.previewInput(a);
    const first = await fixture.store.putPreview(input);
    expect(await fixture.store.putPreview(input)).toEqual(first);
    expect(
      (await fixture.store.putPreview(fixture.previewInput(a, 7, '{"summary":"another"}'))).version,
    ).toBe(2);
    expect(
      await fixture.store.getDraft({
        tenantId: b.tenantId,
        repositoryId: a.repositoryId,
        issueNumber: 7,
      }),
    ).toBeNull();
    await expect(
      fixture.database.transaction(a.tenantId, (q) =>
        q.query('UPDATE planner_drafts SET document_json=$1', ['{}']),
      ),
    ).rejects.toThrow();
  });

  it('retains the original requirements register after saving a revised draft', async () => {
    const binding = await fixture.seedBinding();
    const scope = {
      tenantId: binding.tenantId,
      repositoryId: binding.repositoryId,
      issueNumber: 7,
    };
    const proposed = {
      key: 'REQ-01',
      source: 'Museum workshop notes',
      statement: 'List the exhibits by gallery.',
      status: 'proposed',
    };
    const decided = { ...proposed, source: 'Museum curator decision', status: 'decided' };
    const preview = {
      assumptions: [],
      items: [{ body: '', key: 'TASK-01', requirements: ['REQ-01'], title: 'List exhibits' }],
      openQuestions: [],
      requirements: [proposed],
      schema: 'ctr.planner.preview/v1',
      summary: 'Museum exhibit directory',
    };
    const original = fixture.previewInput(binding, scope.issueNumber, JSON.stringify(preview));
    const revision = fixture.previewInput(
      binding,
      scope.issueNumber,
      JSON.stringify({ ...preview, requirements: [decided] }),
    );

    const first = await fixture.store.putPreview(original);
    const second = await fixture.store.putPreview(revision);
    expect(second).toMatchObject({
      sessionId: first.sessionId,
      version: 2,
      documentJson: revision.documentJson,
      contentHash: revision.contentHash,
    });
    expect(await fixture.store.getDraft(scope)).toEqual(second);

    const history = await fixture.database.transaction(scope.tenantId, (q) =>
      q.query(
        'SELECT version, document_json, content_hash FROM planner_drafts ' +
          'WHERE tenant_id=$1 AND session_id=$2 ORDER BY version',
        [scope.tenantId, first.sessionId],
      ),
    );
    expect(history.rows).toEqual([
      { version: 1, document_json: original.documentJson, content_hash: original.contentHash },
      { version: 2, document_json: revision.documentJson, content_hash: revision.contentHash },
    ]);
  });

  it('accepts only retained queued planner deliveries with matching app-qualified binding', async () => {
    const planner = await fixture.seedBinding();
    const review = await fixture.seedBinding({
      app: 'review',
      shareRepositoryWith: planner,
      githubInstallationId: planner.githubInstallationId,
    });
    const good = await fixture.seedDelivery({
      binding: planner,
      body: '/write 1 ' + 'a'.repeat(64),
    });
    const wrongApp = await fixture.seedDelivery({
      binding: review,
      body: '/write 1 ' + 'a'.repeat(64),
    });
    const pending = await fixture.seedDelivery({
      binding: planner,
      body: '/write 1 ' + 'a'.repeat(64),
      queued: false,
    });
    expect((await fixture.store.loadDelivery(good))?.binding.githubAppId).toBe(planner.githubAppId);
    expect(await fixture.store.loadDelivery(wrongApp)).toBeNull();
    expect(await fixture.store.loadDelivery(pending)).toBeNull();
    expect(
      await fixture.store.loadDelivery({ tenantId: randomUUID(), referenceId: good.referenceId }),
    ).toBeNull();
  });

  it('rejects retained raw, projection, transport, action and installation mismatches', async () => {
    const binding = await fixture.seedBinding();
    const variants = [
      { rawTransform: (p: Record<string, unknown>) => ({ ...p, action: 'edited' }) },
      {
        projectionTransform: (p: Record<string, unknown>) => ({
          ...p,
          sender: { id: 999, type: 'User' },
        }),
      },
      {
        rawTransform: (p: Record<string, unknown>) => ({ ...p, installation: { id: 999 } }),
        projectionTransform: (p: Record<string, unknown>) => ({ ...p, installation: { id: 999 } }),
      },
      { eventHeader: 'pull_request' },
      { contentType: 'text/plain' },
    ];
    for (const variant of variants) {
      const delivery = await fixture.seedDelivery({
        binding,
        body: '/write 1 ' + 'a'.repeat(64),
        ...variant,
      });
      expect(await fixture.store.loadDelivery(delivery)).toBeNull();
    }
  });

  it('refreshes aged permission without using stale allow after denial or unavailable evidence', async () => {
    const { binding, draft, delivery, result } = await decision();
    await fixture.postgres.admin.query('SELECT pg_sleep(16)');
    const held = await claim(result.receipt.id, binding.tenantId);
    expect(await fixture.store.authorizeReceipt(held.lease)).toBe(false);
    await fixture.recordDecision(
      fixture.decision(delivery, draft, { permissionSource: 'unresolved', permission: 'none' }),
    );
    expect(await fixture.store.authorizeReceipt(held.lease)).toBe(false);
    await fixture.recordDecision(fixture.decision(delivery, draft, { permission: 'read' }));
    expect(await fixture.store.authorizeReceipt(held.lease)).toBe(false);
    await fixture.recordDecision(fixture.decision(delivery, draft));
    expect(await fixture.store.authorizeReceipt(held.lease)).toBe(true);
  }, 25_000);

  it('requires fenced no-effect evidence before retry and enforces durable rate delay', async () => {
    const { result, binding } = await decision();
    const first = await claim(result.receipt.id, binding.tenantId);
    expect(await fixture.store.beginSend(first.lease)).toBe(true);
    expect(
      await fixture.store.resolveNoEffect({ ...first.lease, reason: 'not_dispatched', delayMs: 0 }),
    ).toBe(true);
    const second = await claim(result.receipt.id, binding.tenantId);
    expect(second.claimed.mode).toBe('send');
    expect(
      await fixture.store.resolveNoEffect({ ...first.lease, reason: 'not_dispatched', delayMs: 0 }),
    ).toBe(false);
    expect(await fixture.store.beginSend(second.lease)).toBe(true);
    expect(
      await fixture.store.resolveNoEffect({
        ...second.lease,
        reason: 'rate_limited',
        delayMs: 60_000,
      }),
    ).toBe(true);
    expect(
      (
        await fixture.store.claimReceipt({
          tenantId: binding.tenantId,
          receiptId: result.receipt.id,
          owner: randomUUID(),
          leaseMs: 30_000,
        })
      ).mode,
    ).toBe('busy');
  });

  it.each(['denied', 'unavailable'] as const)(
    'uses latest comment command and %s observation at both final checks',
    async (later) => {
      const { binding, draft, delivery, result } = await decision();
      const oldLease = await claim(result.receipt.id, binding.tenantId);
      expect(await fixture.store.authorizeReceipt(oldLease.lease)).toBe(true);
      const edited = await fixture.seedDelivery({
        binding,
        commentId: delivery.commentId,
        body: '/write 1 ' + draft.contentHash,
        action: 'edited',
      });
      const newer = fixture.decision(edited, draft, {
        command: 'write_dry_run',
        commandHash: 'e'.repeat(64),
        permission: later === 'denied' ? 'read' : 'none',
        permissionSource: later === 'denied' ? 'github_live' : 'unresolved',
      });
      await fixture.recordDecision(newer);
      expect([
        await fixture.store.authorizeReceipt(oldLease.lease),
        await fixture.store.beginSend(oldLease.lease),
      ]).toEqual([false, false]);
      await fixture.recordDecision(
        fixture.decision(edited, draft, { command: 'write_dry_run', commandHash: 'e'.repeat(64) }),
      );
      // An allow for a different command is not an allow for the older one.
      expect(await fixture.store.authorizeReceipt(oldLease.lease)).toBe(false);
      expect(await fixture.store.beginSend(oldLease.lease)).toBe(false);
      const other = await fixture.seedDelivery({
        binding,
        body: '/approve-plan 1 ' + draft.contentHash,
      });
      const otherDecision = await fixture.recordDecision(fixture.decision(other, draft));
      const otherLease = await claim(otherDecision.receipt.id, binding.tenantId);
      expect(await fixture.store.authorizeReceipt(otherLease.lease)).toBe(true);
      expect(await fixture.store.beginSend(otherLease.lease)).toBe(true);
      const oldRetry = await fixture.store.loadDelivery(delivery);
      const latestFence = await fixture.database.transaction(binding.tenantId, (q) =>
        q.query(
          'SELECT id::text, reference_id FROM planner_comment_fences f WHERE f.tenant_id=$1 AND f.session_id=$2 AND f.comment_id=$3 ORDER BY f.id DESC LIMIT 1',
          [binding.tenantId, draft.sessionId, delivery.commentId],
        ),
      );
      expect(latestFence.rows[0]).toEqual({
        id: oldRetry!.observationFence,
        reference_id: delivery.referenceId,
      });
      await fixture.store.recordDecision({
        ...fixture.decision(delivery, draft),
        observationFence: oldRetry!.observationFence!,
      });
      expect(await fixture.store.authorizeReceipt(oldLease.lease)).toBe(true);
      expect(await fixture.store.beginSend(oldLease.lease)).toBe(true);
    },
  );

  it.each(['denied', 'unavailable'] as const)(
    'fences an older acquired allow persisted after a newer %s observation',
    async (later) => {
      const { binding, draft, delivery, result } = await decision();
      const lease = await claim(result.receipt.id, binding.tenantId);
      const older = await fixture.store.loadDelivery(delivery);
      expect(older?.observationFence).toBeTruthy();
      const edited = await fixture.seedDelivery({
        binding,
        commentId: delivery.commentId,
        body: '/write 1 ' + draft.contentHash,
        action: 'edited',
      });
      const newer = fixture.decision(edited, draft, {
        command: 'write_dry_run',
        commandHash: 'd'.repeat(64),
        permission: later === 'denied' ? 'read' : 'none',
        permissionSource: later === 'denied' ? 'github_live' : 'unresolved',
      });
      await fixture.recordDecision(newer);
      await expect(
        fixture.store.recordDecision({
          ...fixture.decision(delivery, draft),
          observationFence: older!.observationFence!,
        }),
      ).rejects.toMatchObject({ reason: 'conflict' });
      expect(await fixture.store.authorizeReceipt(lease.lease)).toBe(false);
      expect(await fixture.store.beginSend(lease.lease)).toBe(false);
      await fixture.recordDecision(fixture.decision(delivery, draft));
      expect(await fixture.store.authorizeReceipt(lease.lease)).toBe(true);
    },
  );

  it('does not let invalid signed projections, other comments or tenants fence a valid receipt', async () => {
    const { binding, draft, delivery, result } = await decision();
    const lease = await claim(result.receipt.id, binding.tenantId);
    const invalid = await fixture.seedDelivery({
      binding,
      commentId: delivery.commentId,
      body: 'ordinary text',
      action: 'edited',
      rawTransform: (p) => ({ ...p, action: 'created' }),
    });
    expect(await fixture.store.loadDelivery(invalid)).toBeNull();
    const other = await fixture.seedDelivery({ binding, body: 'ordinary text', action: 'edited' });
    await fixture.store.loadDelivery(other);
    await fixture.store.ignoreDelivery({ ...other, reason: 'non_command' });
    const foreign = await fixture.seedBinding();
    const foreignDelivery = await fixture.seedDelivery({
      binding: foreign,
      commentId: delivery.commentId,
      body: 'ordinary text',
      action: 'edited',
    });
    await fixture.store.loadDelivery(foreignDelivery);
    await fixture.store.ignoreDelivery({ ...foreignDelivery, reason: 'non_command' });
    expect(await fixture.store.authorizeReceipt(lease.lease)).toBe(true);
    expect(draft.version).toBe(1);
  });

  it('serializes concurrent acquisitions and fences a committed but unacknowledged acquisition', async () => {
    const { binding, draft, delivery, result } = await decision();
    const lease = await claim(result.receipt.id, binding.tenantId);
    const [a, b] = await Promise.all([
      fixture.store.loadDelivery(delivery),
      fixture.store.loadDelivery(delivery),
    ]);
    expect(a?.observationFence).toBeTruthy();
    expect(b?.observationFence).toBeTruthy();
    const ids = [a!.observationFence!, b!.observationFence!].sort((x, y) =>
      BigInt(x) < BigInt(y) ? -1 : 1,
    );
    expect(ids[0]).not.toBe(ids[1]);
    await expect(
      fixture.store.recordDecision({
        ...fixture.decision(delivery, draft),
        observationFence: ids[0]!,
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await fixture.store.recordDecision({
      ...fixture.decision(delivery, draft),
      observationFence: ids[1]!,
    });
    expect(await fixture.store.authorizeReceipt(lease.lease)).toBe(true);
    const ambiguous = createPlannerStore({
      async transaction(tenant, operation, signal) {
        await fixture.database.transaction(tenant, operation, signal);
        throw new Error('Synthetic lost COMMIT acknowledgement');
      },
      close: async () => {},
    } as TenantDatabase);
    await expect(ambiguous.loadDelivery(delivery)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(await fixture.store.authorizeReceipt(lease.lease)).toBe(false);
    await fixture.recordDecision(fixture.decision(delivery, draft));
    expect(await fixture.store.authorizeReceipt(lease.lease)).toBe(true);
  });

  it('does not renew an expired pre-read acquisition by persisting a recent response', async () => {
    const { binding, draft, delivery, result } = await decision();
    const lease = await claim(result.receipt.id, binding.tenantId);
    const acquired = await fixture.store.loadDelivery(delivery);
    await fixture.postgres.admin.query('SELECT pg_sleep(16)');
    await expect(
      fixture.store.recordDecision({
        ...fixture.decision(delivery, draft),
        observationFence: acquired!.observationFence!,
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect(await fixture.store.authorizeReceipt(lease.lease)).toBe(false);
    await fixture.recordDecision(fixture.decision(delivery, draft));
    expect(await fixture.store.authorizeReceipt(lease.lease)).toBe(true);
  }, 25_000);

  it('invalidates an older receipt on an ignored or sender-mismatched edit and recovers after cancellation', async () => {
    const { binding, draft, delivery, result } = await decision();
    const lease = await claim(result.receipt.id, binding.tenantId);
    const ignored = await fixture.seedDelivery({
      binding,
      commentId: delivery.commentId,
      body: 'ordinary edited text',
      action: 'edited',
    });
    await fixture.store.loadDelivery(ignored);
    await fixture.store.ignoreDelivery({ ...ignored, reason: 'non_command' });
    expect(await fixture.store.authorizeReceipt(lease.lease)).toBe(false);
    await fixture.recordDecision(fixture.decision(delivery, draft));
    expect(await fixture.store.authorizeReceipt(lease.lease)).toBe(true);
    const mismatch = await fixture.seedDelivery({
      binding,
      commentId: delivery.commentId,
      body: '/write 1 ' + draft.contentHash,
      senderId: 999,
      authorId: 123,
      action: 'edited',
    });
    const ticket = await fixture.store.loadDelivery(mismatch);
    expect(ticket?.observationFence).toBeTruthy();
    await expect(
      fixture.store.recordDecision({
        ...fixture.decision(mismatch, draft),
        observationFence: ticket!.observationFence!,
      }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect(await fixture.store.beginSend(lease.lease)).toBe(false);
    // An uncompleted later acquisition models cancellation; it remains blocking
    // until a genuinely fresh acquisition and decision is committed.
    await fixture.store.loadDelivery(delivery);
    expect(await fixture.store.authorizeReceipt(lease.lease)).toBe(false);
    await fixture.recordDecision(fixture.decision(delivery, draft));
    expect(await fixture.store.authorizeReceipt(lease.lease)).toBe(true);
  });

  it('serializes distinct edited attempts per comment through sending, delay and uncertainty', async () => {
    const { binding, draft, delivery, result } = await decision();
    const firstLease = await claim(result.receipt.id, binding.tenantId);
    expect(await fixture.store.beginSend(firstLease.lease)).toBe(true);
    const edited = await fixture.seedDelivery({
      binding,
      commentId: delivery.commentId,
      body: '/write 1 ' + draft.contentHash,
      action: 'edited',
    });
    const second = await fixture.recordDecision(
      fixture.decision(edited, draft, { command: 'write_dry_run', commandHash: 'b'.repeat(64) }),
    );
    const secondLease = await claim(second.receipt.id, binding.tenantId);
    expect(await fixture.store.beginSend(secondLease.lease)).toBe(false);
    expect(await fixture.store.authorizeReceipt(secondLease.lease)).toBe(false);
    expect(
      await fixture.store.resolveNoEffect({
        ...firstLease.lease,
        reason: 'rate_limited',
        delayMs: 60_000,
      }),
    ).toBe(true);
    expect(await fixture.store.beginSend(secondLease.lease)).toBe(false);
    const independentDelivery = await fixture.seedDelivery({
      binding,
      body: '/approve-plan 1 ' + draft.contentHash,
    });
    const independent = await fixture.recordDecision(fixture.decision(independentDelivery, draft));
    const independentLease = await claim(independent.receipt.id, binding.tenantId);
    expect(await fixture.store.beginSend(independentLease.lease)).toBe(true);
    expect(await fixture.store.markUncertain(independentLease.lease)).toBe(true);
    const nextEdit = await fixture.seedDelivery({
      binding,
      commentId: independentDelivery.commentId,
      body: '/write 1 ' + draft.contentHash,
      action: 'edited',
    });
    const blocked = await fixture.recordDecision(
      fixture.decision(nextEdit, draft, { command: 'write_dry_run', commandHash: 'c'.repeat(64) }),
    );
    const blockedLease = await claim(blocked.receipt.id, binding.tenantId);
    expect(await fixture.store.beginSend(blockedLease.lease)).toBe(false);
  });

  it('rejects direct forged terminal state, lease owner switch and epoch jumps', async () => {
    const { result, binding } = await decision();
    const tryUpdate = async (statement: string, params: unknown[]) => {
      let failure: unknown;
      await expect(
        fixture.database.transaction(binding.tenantId, async (q) => {
          try {
            await q.query(statement, params);
          } catch (error) {
            failure = error;
            throw error;
          }
        }),
      ).rejects.toThrow();
      expect(failure).toBeDefined();
    };
    await tryUpdate(
      "UPDATE planner_receipts SET state='verified',remote_comment_id=123,verified_at=clock_timestamp() WHERE id=$1",
      [result.receipt.id],
    );
    const held = await claim(result.receipt.id, binding.tenantId);
    await tryUpdate(
      "UPDATE planner_receipts SET state='verified',lease_owner=NULL,lease_until=NULL,remote_comment_id=123,verified_at=clock_timestamp() WHERE id=$1",
      [result.receipt.id],
    );
    await tryUpdate('UPDATE planner_receipts SET lease_owner=$2 WHERE id=$1', [
      result.receipt.id,
      randomUUID(),
    ]);
    await tryUpdate('UPDATE planner_receipts SET lease_epoch=lease_epoch+2 WHERE id=$1', [
      result.receipt.id,
    ]);
    expect(await fixture.store.beginSend(held.lease)).toBe(true);
    await tryUpdate(
      "UPDATE planner_receipts SET state='pending',lease_owner=NULL,lease_until=NULL,retry_not_before=clock_timestamp() WHERE id=$1",
      [result.receipt.id],
    );
  });

  it('audits bot and non-command ignores idempotently without creating authorization', async () => {
    const binding = await fixture.seedBinding();
    const bot = await fixture.seedDelivery({
      binding,
      body: '/approve-plan 1 ' + 'a'.repeat(64),
      userType: 'Bot',
    });
    const first = await fixture.store.ignoreDelivery({ ...bot, reason: 'bot' });
    expect(await fixture.store.ignoreDelivery({ ...bot, reason: 'bot' })).toEqual(first);
    const human = await fixture.seedDelivery({
      binding,
      body: '/approve-plan 1 ' + 'a'.repeat(64),
    });
    await expect(
      fixture.store.ignoreDelivery({ ...human, reason: 'non_command' }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    expect(
      (
        await fixture.postgres.admin.query(
          'SELECT count(*)::int AS n FROM ' +
            fixture.table('planner_dry_run_authorizations') +
            ' WHERE tenant_id=$1',
          [binding.tenantId],
        )
      ).rows[0].n,
    ).toBe(0);
  });

  it('distinguishes denied, unverified permission, stale draft and dry-run authorization', async () => {
    const binding = await fixture.seedBinding(),
      draft = await fixture.store.putPreview(fixture.previewInput(binding));
    for (const [permission, source, expected] of [
      ['read', 'github_live', 'denied'],
      ['write', 'unresolved', 'permission_unavailable'],
    ] as const) {
      const delivery = await fixture.seedDelivery({
        binding,
        body: '/approve-plan 1 ' + draft.contentHash,
      });
      const result = await fixture.recordDecision(
        fixture.decision(delivery, draft, { permission, permissionSource: source }),
      );
      expect(result.outcome).toBe(expected);
    }
    const stale = await fixture.seedDelivery({
      binding,
      body: '/approve-plan 1 ' + draft.contentHash,
    });
    expect(
      (await fixture.recordDecision(fixture.decision(stale, draft, { expectedVersion: 2 })))
        .outcome,
    ).toBe('stale');
    const valid = await fixture.seedDelivery({
      binding,
      body: '/approve-plan 1 ' + draft.contentHash,
    });
    const approved = await fixture.recordDecision(fixture.decision(valid, draft));
    expect(approved.outcome).toBe('dry_run_authorized');
    expect(approved.receipt.body).toContain('No plan-write approval');
    expect(await fixture.recordDecision(fixture.decision(valid, draft))).toEqual(approved);
    expect(
      await fixture.recordDecision(fixture.decision(valid, draft, { permission: 'read' })),
    ).toEqual(approved);
    const held = await claim(approved.receipt.id, binding.tenantId);
    expect(await fixture.store.authorizeReceipt(held.lease)).toBe(false);
    await fixture.recordDecision(fixture.decision(valid, draft));
    expect(await fixture.store.authorizeReceipt(held.lease)).toBe(true);
  });

  it('requires a matching preview authorization for a write dry-run and never writes objects', async () => {
    const binding = await fixture.seedBinding(),
      draft = await fixture.store.putPreview(fixture.previewInput(binding));
    const before = await fixture.seedDelivery({ binding, body: '/write 1 ' + draft.contentHash });
    expect(
      (await fixture.recordDecision(fixture.decision(before, draft, { command: 'write_dry_run' })))
        .outcome,
    ).toBe('stale');
    const approve = await fixture.seedDelivery({
      binding,
      body: '/approve-plan 1 ' + draft.contentHash,
    });
    await fixture.recordDecision(fixture.decision(approve, draft));
    const after = await fixture.seedDelivery({ binding, body: '/write 1 ' + draft.contentHash });
    expect(
      (await fixture.recordDecision(fixture.decision(after, draft, { command: 'write_dry_run' })))
        .outcome,
    ).toBe('dry_run_ready');
  });

  it('fences concurrent claims and keeps uncertain sends in reconciliation permanently', async () => {
    const { result, binding } = await decision();
    const { lease } = await claim(result.receipt.id, binding.tenantId);
    expect(
      (
        await fixture.store.claimReceipt({
          tenantId: binding.tenantId,
          receiptId: result.receipt.id,
          owner: randomUUID(),
          leaseMs: 30_000,
        })
      ).mode,
    ).toBe('busy');
    expect(await fixture.store.authorizeReceipt(lease)).toBe(true);
    expect(await fixture.store.beginSend(lease)).toBe(true);
    expect(await fixture.store.beginSend(lease)).toBe(false);
    expect(await fixture.store.releaseBeforeSend(lease)).toBe(false);
    expect(await fixture.store.markUncertain(lease)).toBe(true);
    const replay = await claim(result.receipt.id, binding.tenantId);
    expect(replay.claimed.mode).toBe('reconcile');
    expect(await fixture.store.beginSend(replay.lease)).toBe(false);
    expect(await fixture.store.markUncertain(lease)).toBe(false);
    await expect(
      fixture.store.completeReceipt({
        ...lease,
        remoteAppId: binding.githubAppId,
        remoteCommentId: 90001,
        remoteBodyHash: result.receipt.bodyHash,
      }),
    ).rejects.toMatchObject({ reason: 'stale_lease' });
  });

  it('requires exact app-owned remote receipt identity and confirms completion once', async () => {
    const { result, binding } = await decision();
    const { lease } = await claim(result.receipt.id, binding.tenantId);
    await fixture.store.beginSend(lease);
    const proof = {
      ...lease,
      remoteAppId: binding.githubAppId,
      remoteCommentId: 90002,
      remoteBodyHash: result.receipt.bodyHash,
    };
    await expect(
      fixture.store.completeReceipt({ ...proof, remoteAppId: binding.githubAppId + 1 }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    await expect(
      fixture.store.completeReceipt({ ...proof, remoteBodyHash: 'a'.repeat(64) }),
    ).rejects.toMatchObject({ reason: 'conflict' });
    const completed = await fixture.store.completeReceipt(proof);
    expect(completed.state).toBe('verified');
    expect(await fixture.store.completeReceipt(proof)).toEqual(completed);
    expect(
      (
        await fixture.store.claimReceipt({
          tenantId: binding.tenantId,
          receiptId: result.receipt.id,
          owner: randomUUID(),
          leaseMs: 30_000,
        })
      ).mode,
    ).toBe('verified');
    await expect(
      fixture.store.completeReceipt({ ...proof, remoteCommentId: 90003 }),
    ).rejects.toMatchObject({ reason: 'conflict' });
  });

  it('releases only definite pre-send work and rejects revoked or stale authorities', async () => {
    const { result, binding } = await decision();
    const first = await claim(result.receipt.id, binding.tenantId);
    expect(await fixture.store.releaseBeforeSend(first.lease)).toBe(true);
    const second = await claim(result.receipt.id, binding.tenantId);
    expect(second.claimed.mode).toBe('send');
    await fixture.store.putPreview(fixture.previewInput(binding, 7, '{"summary":"updated"}'));
    expect(await fixture.store.authorizeReceipt(second.lease)).toBe(false);
    await fixture.postgres.admin.query(
      'UPDATE ' +
        fixture.table('installations') +
        ' SET suspended_at=clock_timestamp() WHERE id=$1',
      [binding.installationId],
    );
    await expect(
      fixture.store.claimReceipt({
        tenantId: binding.tenantId,
        receiptId: result.receipt.id,
        owner: randomUUID(),
        leaseMs: 30_000,
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
  });

  it('refuses stale or future permission observations without leaving an attempt', async () => {
    const binding = await fixture.seedBinding(),
      draft = await fixture.store.putPreview(fixture.previewInput(binding));
    const delivery = await fixture.seedDelivery({
      binding,
      body: '/approve-plan 1 ' + draft.contentHash,
    });
    for (const delta of [-60_000, 60_000])
      await expect(
        fixture.recordDecision(
          fixture.decision(delivery, draft, {
            permissionCheckedAt: new Date(Date.now() + delta).toISOString(),
          }),
        ),
      ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(
      (
        await fixture.database.transaction(binding.tenantId, (q) =>
          q.query('SELECT id FROM planner_attempts'),
        )
      ).rowCount,
    ).toBe(0);
  });

  it('allows an empty owner downgrade and atomically refuses retained cross-tenant work', async () => {
    const owned = await startPlannerFixture();
    const client = await owned.postgres.worker.connect();
    const downgrade = await readFile(
      new URL('../migrations/0037_planner_comment_runtime.down.sql', import.meta.url),
      'utf8',
    );
    const interviewDowngrade = await readFile(
      new URL('../migrations/0053_planner_interview.down.sql', import.meta.url),
      'utf8',
    );
    try {
      const role = await client.query<{ privileged: boolean }>(
        'SELECT rolsuper OR rolbypassrls AS privileged FROM pg_roles WHERE rolname=current_user',
      );
      expect(role.rows[0]?.privileged).toBe(false);
      await client.query('BEGIN');
      await client.query('SET LOCAL search_path TO "' + owned.schema + '",pg_catalog');
      // Unapply the dependent empty interview schema before the older runtime.
      await client.query(
        await readFile(
          new URL('../migrations/0064_planning_manifest.down.sql', import.meta.url),
          'utf8',
        ),
      );
      await client.query(
        await readFile(
          new URL('../migrations/0059_planner_scope_drafts.down.sql', import.meta.url),
          'utf8',
        ),
      );
      await client.query(interviewDowngrade);
      await client.query(downgrade);
      expect(
        (
          await client.query('SELECT to_regclass($1) AS relation', [
            owned.schema + '.planner_sessions',
          ])
        ).rows[0]?.relation,
      ).toBeNull();
      await client.query('ROLLBACK');
      const bindings = [];
      for (let count = 0; count < 2; count++) {
        const binding = await owned.seedBinding();
        bindings.push(binding);
        await owned.store.putPreview(owned.previewInput(binding));
      }
      let restrictedFailure: unknown;
      await expect(
        owned.database.transaction(bindings[0]!.tenantId, async (q) => {
          try {
            await q.query(downgrade);
          } catch (error) {
            restrictedFailure = error;
            throw error;
          }
        }),
      ).rejects.toThrow();
      expect(restrictedFailure).toMatchObject({ code: '42501' });
      await client.query('BEGIN');
      await client.query('SET LOCAL search_path TO "' + owned.schema + '",pg_catalog');
      await expect(client.query(downgrade)).rejects.toThrow(
        'retained planner work prevents downgrade',
      );
      await client.query('ROLLBACK');
      const policies = await client.query<{ relforcerowsecurity: boolean }>(
        "SELECT c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname IN ('planner_sessions','planner_drafts','planner_attempts','planner_delivery_observations','planner_dry_run_authorizations','planner_receipts','planner_ignored_deliveries','planner_send_resolutions','planner_comment_fences')",
        [owned.schema],
      );
      expect(policies.rows).toHaveLength(9);
      expect(policies.rows.every((row) => row.relforcerowsecurity)).toBe(true);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
      await owned.close();
    }
  }, 30_000);

  it('does not report a preview or retain partial writes after COMMIT returns ROLLBACK', async () => {
    const binding = await fixture.seedBinding();
    const aborted: TenantDatabase = {
      transaction: (tenant, operation, signal) =>
        fixture.database.transaction(
          tenant,
          async (q) => {
            const value = await operation(q);
            await q.query('SELECT 1/0').catch(() => undefined);
            return value;
          },
          signal,
        ),
      close: async () => {},
    };
    await expect(
      createPlannerStore(aborted).putPreview(fixture.previewInput(binding)),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(
      await fixture.store.getDraft({
        tenantId: binding.tenantId,
        repositoryId: binding.repositoryId,
        issueNumber: 7,
      }),
    ).toBeNull();
  });
});
