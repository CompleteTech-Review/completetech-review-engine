import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';

type Fixture = Awaited<ReturnType<typeof startInstallationLifecycleFixture>>;
type Store = ReturnType<Fixture['store']>;
type ApplyInput = Parameters<Store['apply']>[0];
type ApplyResult = Awaited<ReturnType<Store['apply']>>;

interface Candidate {
  readonly kind: 'suspension' | 'metadata' | 'deletion' | 'reactivation';
  readonly expectedState: 'active' | 'suspended' | 'deleted';
  readonly request: ApplyInput;
}

function startTogether<T>(
  operations: [() => Promise<T>, () => Promise<T>],
): [Promise<PromiseSettledResult<T>>, Promise<PromiseSettledResult<T>>] {
  let readyCount = 0;
  let release!: () => void;
  let bothReady!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    bothReady = resolve;
  });
  const start = async (operation: () => Promise<T>): Promise<PromiseSettledResult<T>> => {
    readyCount += 1;
    if (readyCount === operations.length) bothReady();
    await gate;
    try {
      return { status: 'fulfilled', value: await operation() };
    } catch (reason) {
      return { status: 'rejected', reason };
    }
  };
  const pair: [Promise<PromiseSettledResult<T>>, Promise<PromiseSettledResult<T>>] = [
    start(operations[0]),
    start(operations[1]),
  ];
  void ready.then(release);
  return pair;
}

function assertExactlyOneWinner(
  outcomes: readonly [PromiseSettledResult<ApplyResult>, PromiseSettledResult<ApplyResult>],
  candidates: readonly [Candidate, Candidate],
): { winner: Candidate; loser: Candidate } {
  const fulfilledIndexes = outcomes.flatMap((outcome, index) =>
    outcome.status === 'fulfilled' ? [index] : [],
  );
  const rejectedIndexes = outcomes.flatMap((outcome, index) =>
    outcome.status === 'rejected' ? [index] : [],
  );
  expect(fulfilledIndexes).toHaveLength(1);
  expect(rejectedIndexes).toHaveLength(1);

  const winnerIndex = fulfilledIndexes[0]!;
  const loserIndex = rejectedIndexes[0]!;
  const winnerOutcome = outcomes[winnerIndex]!;
  const loserOutcome = outcomes[loserIndex]!;

  expect(winnerOutcome.status).toBe('fulfilled');
  expect(loserOutcome.status).toBe('rejected');
  if (loserOutcome.status === 'rejected') {
    expect(loserOutcome.reason).toMatchObject({ reason: 'unavailable' });
  }
  return { winner: candidates[winnerIndex]!, loser: candidates[loserIndex]! };
}

async function queryReceipts(fixture: Fixture) {
  const result = await fixture.admin.query<{
    delivery_id: string;
    expected_revision: string;
    revision: string;
    state: string;
    observation_sha256: string;
  }>(
    `SELECT delivery_id,expected_revision::text,revision::text,state,observation_sha256 FROM "${fixture.schema}".installation_lifecycle_receipts ORDER BY revision`,
  );
  return result.rows;
}

async function queryState(fixture: Fixture) {
  const result = await fixture.admin.query<{ revision: string; state: string }>(
    `SELECT revision::text,state FROM "${fixture.schema}".installation_lifecycle_state WHERE installation_id=$1`,
    [fixture.installationId],
  );
  return result.rows;
}

async function queryBindings(fixture: Fixture) {
  const result = await fixture.admin.query<{
    app_namespace: string;
    github_repo_id: string;
    full_name: string;
    default_branch: string;
    archived: boolean;
  }>(
    `SELECT b.app_namespace,r.github_repo_id::text,r.full_name,r.default_branch,r.archived FROM "${fixture.schema}".repository_installation_bindings b JOIN "${fixture.schema}".repositories r ON r.id=b.repository_id WHERE b.installation_id=$1 ORDER BY r.github_repo_id`,
    [fixture.installationId],
  );
  return result.rows;
}

async function queryRepositories(fixture: Fixture) {
  const result = await fixture.admin.query<{
    github_repo_id: string;
    full_name: string;
    default_branch: string;
    archived: boolean;
  }>(
    `SELECT github_repo_id::text,full_name,default_branch,archived FROM "${fixture.schema}".repositories WHERE tenant_id=$1 ORDER BY github_repo_id`,
    [fixture.tenantId],
  );
  return result.rows;
}

async function queryRoutes(fixture: Fixture) {
  const result = await fixture.admin.query(
    `SELECT 1 FROM "${fixture.schema}".webhook_installation_routes WHERE installation_id=$1`,
    [fixture.installationId],
  );
  return result.rows;
}

async function querySuspendedAt(fixture: Fixture) {
  const result = await fixture.admin.query<{ suspended_at: Date | null }>(
    `SELECT suspended_at FROM "${fixture.schema}".installations WHERE id=$1`,
    [fixture.installationId],
  );
  return result.rows[0]?.suspended_at ?? null;
}

function buildSuspensionVsMetadata(fixture: Fixture, captured: Awaited<ReturnType<Store['read']>>) {
  const suspension: Candidate = {
    kind: 'suspension',
    expectedState: 'suspended',
    request: {
      deliveryId: randomUUID(),
      expectedRevision: captured.revision,
      expectedBinding: captured,
      observation: fixture.observation({
        state: 'suspended',
        suspendedAt: '2026-11-13T12:00:00.000Z',
        repositories: [],
      }),
    },
  };
  const metadata: Candidate = {
    kind: 'metadata',
    expectedState: 'active',
    request: {
      deliveryId: randomUUID(),
      expectedRevision: captured.revision,
      expectedBinding: captured,
      observation: fixture.observation({
        repositories: [
          {
            id: '301',
            ownerId: '42',
            fullName: 'installation-org/example',
            defaultBranch: 'main',
            archived: false,
          },
          {
            id: '302',
            ownerId: '42',
            fullName: 'installation-org/second',
            defaultBranch: 'develop',
            archived: true,
          },
        ],
      }),
    },
  };
  return [suspension, metadata] as const;
}

function buildDeletionVsReactivation(
  fixture: Fixture,
  suspendedBinding: Awaited<ReturnType<Store['read']>>,
) {
  const deletion: Candidate = {
    kind: 'deletion',
    expectedState: 'deleted',
    request: {
      deliveryId: randomUUID(),
      expectedRevision: suspendedBinding.revision,
      expectedBinding: suspendedBinding,
      observation: fixture.observation({
        state: 'deleted',
        repositories: [],
      }),
    },
  };
  const reactivation: Candidate = {
    kind: 'reactivation',
    expectedState: 'active',
    request: {
      deliveryId: randomUUID(),
      expectedRevision: suspendedBinding.revision,
      expectedBinding: suspendedBinding,
      observation: fixture.observation(),
    },
  };
  return [deletion, reactivation] as const;
}

async function verifySuspensionVsMetadataWinner(
  fixture: Fixture,
  firstStore: Store,
  secondStore: Store,
  winner: Candidate,
  loser: Candidate,
) {
  expect(await firstStore.read()).toMatchObject({ state: winner.expectedState, revision: '1' });
  expect(await queryState(fixture)).toEqual([{ revision: '1', state: winner.expectedState }]);

  const receipts = await queryReceipts(fixture);
  expect(receipts).toHaveLength(1);
  expect(receipts[0]).toMatchObject({
    delivery_id: winner.request.deliveryId,
    expected_revision: '0',
    revision: '1',
    state: winner.expectedState,
  });
  expect(receipts[0]?.observation_sha256).toMatch(/^[a-f0-9]{64}$/);

  if (winner.kind === 'suspension') {
    expect(await queryBindings(fixture)).toEqual([]);
    expect(await queryRepositories(fixture)).toEqual([]);
    expect(await queryRoutes(fixture)).toEqual([]);
    expect(await querySuspendedAt(fixture)).not.toBeNull();
  } else {
    expect(await queryBindings(fixture)).toEqual([
      {
        app_namespace: 'review',
        github_repo_id: '301',
        full_name: 'installation-org/example',
        default_branch: 'main',
        archived: false,
      },
      {
        app_namespace: 'review',
        github_repo_id: '302',
        full_name: 'installation-org/second',
        default_branch: 'develop',
        archived: true,
      },
    ]);
    expect(await queryRepositories(fixture)).toEqual([
      {
        github_repo_id: '301',
        full_name: 'installation-org/example',
        default_branch: 'main',
        archived: false,
      },
      {
        github_repo_id: '302',
        full_name: 'installation-org/second',
        default_branch: 'develop',
        archived: true,
      },
    ]);
    expect(await querySuspendedAt(fixture)).toBeNull();
  }

  expect(await secondStore.apply(winner.request)).toEqual({
    status: 'replayed',
    revision: '1',
    state: winner.expectedState,
  });
  await expect(firstStore.apply(loser.request)).rejects.toMatchObject({ reason: 'unavailable' });

  expect(await queryReceipts(fixture)).toHaveLength(1);
  expect(await queryState(fixture)).toEqual([{ revision: '1', state: winner.expectedState }]);
}

async function verifyDeletionVsReactivationWinner(
  fixture: Fixture,
  firstStore: Store,
  secondStore: Store,
  initialSuspensionDeliveryId: string,
  winner: Candidate,
  loser: Candidate,
) {
  expect(await firstStore.read()).toMatchObject({ state: winner.expectedState, revision: '2' });
  expect(await queryState(fixture)).toEqual([{ revision: '2', state: winner.expectedState }]);

  const receipts = await queryReceipts(fixture);
  expect(receipts).toHaveLength(2);
  expect(receipts[0]).toMatchObject({
    delivery_id: initialSuspensionDeliveryId,
    expected_revision: '0',
    revision: '1',
    state: 'suspended',
  });
  expect(receipts[1]).toMatchObject({
    delivery_id: winner.request.deliveryId,
    expected_revision: '1',
    revision: '2',
    state: winner.expectedState,
  });
  expect(receipts[1]?.observation_sha256).toMatch(/^[a-f0-9]{64}$/);

  if (winner.kind === 'deletion') {
    expect(await queryBindings(fixture)).toEqual([]);
    expect(await queryRepositories(fixture)).toEqual([]);
    expect(await queryRoutes(fixture)).toEqual([]);
    expect(await querySuspendedAt(fixture)).not.toBeNull();
  } else {
    expect(await queryBindings(fixture)).toEqual([
      {
        app_namespace: 'review',
        github_repo_id: '301',
        full_name: 'installation-org/example',
        default_branch: 'main',
        archived: false,
      },
    ]);
    expect(await queryRepositories(fixture)).toEqual([
      {
        github_repo_id: '301',
        full_name: 'installation-org/example',
        default_branch: 'main',
        archived: false,
      },
    ]);
    expect(await querySuspendedAt(fixture)).toBeNull();
  }

  expect(await secondStore.apply(winner.request)).toEqual({
    status: 'replayed',
    revision: '2',
    state: winner.expectedState,
  });
  await expect(firstStore.apply(loser.request)).rejects.toMatchObject({ reason: 'unavailable' });

  if (winner.kind === 'deletion') {
    const deletedBinding = await secondStore.read();
    expect(deletedBinding).toMatchObject({ state: 'deleted', revision: '2' });
    await expect(
      secondStore.apply({
        deliveryId: randomUUID(),
        expectedRevision: deletedBinding.revision,
        expectedBinding: deletedBinding,
        observation: fixture.observation(),
      }),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    expect(await firstStore.read()).toMatchObject({ state: 'deleted', revision: '2' });
    expect(await queryBindings(fixture)).toEqual([]);
    expect(await queryRepositories(fixture)).toEqual([]);
    expect(await queryRoutes(fixture)).toEqual([]);
  }

  expect(await queryReceipts(fixture)).toHaveLength(2);
  expect(await queryState(fixture)).toEqual([{ revision: '2', state: winner.expectedState }]);
}

describe.skipIf(!enabled)('installation competing transitions', () => {
  it('accepts one winner when suspension races a different metadata snapshot on revision 0', async () => {
    const fixture = await startInstallationLifecycleFixture();
    try {
      const firstStore = fixture.store();
      const secondStore = fixture.store();
      const captured = await firstStore.read();
      expect(captured).toMatchObject({ state: 'active', revision: '0' });

      const [suspension, metadata] = buildSuspensionVsMetadata(fixture, captured);
      const outcomes = await Promise.all(
        startTogether([
          () => firstStore.apply(suspension.request),
          () => secondStore.apply(metadata.request),
        ]),
      );
      const { winner, loser } = assertExactlyOneWinner(outcomes, [suspension, metadata]);
      const winnerOutcome = outcomes[winner === suspension ? 0 : 1];
      expect(winnerOutcome).toEqual({
        status: 'fulfilled',
        value: { status: 'applied', revision: '1', state: winner.expectedState },
      });

      await verifySuspensionVsMetadataWinner(fixture, firstStore, secondStore, winner, loser);
    } finally {
      await fixture.close();
    }
  });

  it.each(['suspension-first', 'metadata-first'] as const)(
    'rejects the stale competing delivery deterministically for %s',
    async (order) => {
      const fixture = await startInstallationLifecycleFixture();
      try {
        const firstStore = fixture.store();
        const secondStore = fixture.store();
        const captured = await firstStore.read();
        expect(captured).toMatchObject({ state: 'active', revision: '0' });

        const [suspension, metadata] = buildSuspensionVsMetadata(fixture, captured);
        const [winner, loser] =
          order === 'suspension-first' ? [suspension, metadata] : [metadata, suspension];

        expect(await firstStore.apply(winner.request)).toEqual({
          status: 'applied',
          revision: '1',
          state: winner.expectedState,
        });
        await expect(secondStore.apply(loser.request)).rejects.toMatchObject({
          reason: 'unavailable',
        });

        await verifySuspensionVsMetadataWinner(fixture, firstStore, secondStore, winner, loser);
      } finally {
        await fixture.close();
      }
    },
  );

  it('accepts one winner when deletion races reactivation from a suspended state', async () => {
    const fixture = await startInstallationLifecycleFixture();
    try {
      const firstStore = fixture.store();
      const secondStore = fixture.store();
      const initial = await firstStore.read();
      const initialSuspensionDeliveryId = randomUUID();
      expect(
        await firstStore.apply({
          deliveryId: initialSuspensionDeliveryId,
          expectedRevision: initial.revision,
          expectedBinding: initial,
          observation: fixture.observation({
            state: 'suspended',
            suspendedAt: '2026-11-13T12:00:00.000Z',
            repositories: [],
          }),
        }),
      ).toEqual({ status: 'applied', revision: '1', state: 'suspended' });

      const suspendedBinding = await secondStore.read();
      expect(suspendedBinding).toMatchObject({ state: 'suspended', revision: '1' });

      const [deletion, reactivation] = buildDeletionVsReactivation(fixture, suspendedBinding);
      const outcomes = await Promise.all(
        startTogether([
          () => firstStore.apply(deletion.request),
          () => secondStore.apply(reactivation.request),
        ]),
      );
      const { winner, loser } = assertExactlyOneWinner(outcomes, [deletion, reactivation]);
      const winnerOutcome = outcomes[winner === deletion ? 0 : 1];
      expect(winnerOutcome).toEqual({
        status: 'fulfilled',
        value: { status: 'applied', revision: '2', state: winner.expectedState },
      });

      await verifyDeletionVsReactivationWinner(
        fixture,
        firstStore,
        secondStore,
        initialSuspensionDeliveryId,
        winner,
        loser,
      );
    } finally {
      await fixture.close();
    }
  });

  it.each(['deletion-first', 'reactivation-first'] as const)(
    'rejects the stale suspended-state transition deterministically for %s',
    async (order) => {
      const fixture = await startInstallationLifecycleFixture();
      try {
        const firstStore = fixture.store();
        const secondStore = fixture.store();
        const initial = await firstStore.read();
        const initialSuspensionDeliveryId = randomUUID();
        expect(
          await firstStore.apply({
            deliveryId: initialSuspensionDeliveryId,
            expectedRevision: initial.revision,
            expectedBinding: initial,
            observation: fixture.observation({
              state: 'suspended',
              suspendedAt: '2026-11-13T12:00:00.000Z',
              repositories: [],
            }),
          }),
        ).toEqual({ status: 'applied', revision: '1', state: 'suspended' });

        const suspendedBinding = await secondStore.read();
        expect(suspendedBinding).toMatchObject({ state: 'suspended', revision: '1' });

        const [deletion, reactivation] = buildDeletionVsReactivation(fixture, suspendedBinding);
        const [winner, loser] =
          order === 'deletion-first' ? [deletion, reactivation] : [reactivation, deletion];

        expect(await firstStore.apply(winner.request)).toEqual({
          status: 'applied',
          revision: '2',
          state: winner.expectedState,
        });
        await expect(secondStore.apply(loser.request)).rejects.toMatchObject({
          reason: 'unavailable',
        });

        await verifyDeletionVsReactivationWinner(
          fixture,
          firstStore,
          secondStore,
          initialSuspensionDeliveryId,
          winner,
          loser,
        );
      } finally {
        await fixture.close();
      }
    },
  );
});
