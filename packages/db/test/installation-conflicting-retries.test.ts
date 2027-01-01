import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  openInstallationControlDatabase,
  type InstallationControlDatabase,
  type LifecycleControlBinding,
  type LifecycleControlObservation,
} from '../src/installation-lifecycle.js';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';

type Fixture = Awaited<ReturnType<typeof startInstallationLifecycleFixture>>;
type Store = ReturnType<Fixture['store']>;
type ApplyInput = Parameters<Store['apply']>[0];
type ApplyResult = Awaited<ReturnType<Store['apply']>>;

interface Candidate {
  readonly kind: 'suspension' | 'metadata';
  readonly expectedState: 'suspended' | 'active';
  readonly request: ApplyInput;
}

interface PlannerContext {
  readonly installationId: string;
  readonly activationDeliveryId: string;
  readonly connectionString: string;
  readonly before: LifecycleControlBinding;
  store: InstallationControlDatabase;
}

const primaryRepo = {
  id: '301',
  ownerId: '42',
  fullName: 'installation-org/example',
  defaultBranch: 'main',
  archived: false,
} as const;

const secondaryRepo = {
  id: '302',
  ownerId: '42',
  fullName: 'installation-org/second',
  defaultBranch: 'develop',
  archived: true,
} as const;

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

async function queryReceipts(fixture: Fixture, installationId: string) {
  const result = await fixture.admin.query<{
    delivery_id: string;
    expected_revision: string;
    revision: string;
    state: string;
    observation: LifecycleControlObservation;
    observation_sha256: string;
    computed_sha256: string;
  }>(
    `SELECT delivery_id,
            expected_revision::text,
            revision::text,
            state,
            observation,
            observation_sha256,
            pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(observation::text,'UTF8')),'hex') AS computed_sha256
     FROM "${fixture.schema}".installation_lifecycle_receipts
     WHERE tenant_id=$1 AND installation_id=$2
     ORDER BY revision`,
    [fixture.tenantId, installationId],
  );
  return result.rows;
}

async function queryState(fixture: Fixture, installationId: string) {
  const result = await fixture.admin.query<{ revision: string; state: string }>(
    `SELECT revision::text,state
     FROM "${fixture.schema}".installation_lifecycle_state
     WHERE tenant_id=$1 AND installation_id=$2`,
    [fixture.tenantId, installationId],
  );
  return result.rows;
}

async function queryBindings(fixture: Fixture, installationId: string) {
  const result = await fixture.admin.query<{
    app_namespace: string;
    github_repo_id: string;
    full_name: string;
    default_branch: string;
    archived: boolean;
  }>(
    `SELECT b.app_namespace,
            r.github_repo_id::text,
            r.full_name,
            r.default_branch,
            r.archived
     FROM "${fixture.schema}".repository_installation_bindings b
     JOIN "${fixture.schema}".repositories r ON r.id=b.repository_id
     WHERE b.tenant_id=$1 AND b.installation_id=$2
     ORDER BY r.github_repo_id`,
    [fixture.tenantId, installationId],
  );
  return result.rows;
}

async function queryRoutes(fixture: Fixture, installationId: string) {
  const result = await fixture.admin.query(
    `SELECT 1 FROM "${fixture.schema}".webhook_installation_routes WHERE installation_id=$1`,
    [installationId],
  );
  return result.rows;
}

async function querySuspendedAt(fixture: Fixture, installationId: string) {
  const result = await fixture.admin.query<{ suspended_at: Date | null }>(
    `SELECT suspended_at FROM "${fixture.schema}".installations WHERE tenant_id=$1 AND id=$2`,
    [fixture.tenantId, installationId],
  );
  return result.rows[0]?.suspended_at ?? null;
}

async function provisionPlannerBinding(fixture: Fixture): Promise<PlannerContext> {
  const installationId = randomUUID();
  const activationDeliveryId = randomUUID();
  const plannerRole = 'planner_control';
  const plannerPassword = randomUUID();
  await fixture.admin.query(
    `INSERT INTO "${fixture.schema}".installations(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id) VALUES($1,$2,$3,102,'planner','planner',202)`,
    [installationId, fixture.tenantId, fixture.organizationId],
  );
  await fixture.admin.query(`CREATE ROLE ${plannerRole} LOGIN PASSWORD '${plannerPassword}'`);
  await fixture.admin.query(`GRANT USAGE ON SCHEMA "${fixture.schema}" TO ${plannerRole}`);
  await fixture.admin.query(
    `GRANT EXECUTE ON FUNCTION "${fixture.schema}".installation_lifecycle_read(text),"${fixture.schema}".installation_lifecycle_apply(text,uuid,bigint,jsonb,jsonb) TO ${plannerRole}`,
  );
  await fixture.owner.query(
    `INSERT INTO "${fixture.schema}".installation_control_grants(role_oid,role_name,routing_tenant,organization_id,installation_id,app_namespace,github_app_id) SELECT oid,rolname,$1,$2,$3,'planner',202 FROM pg_roles WHERE rolname=$4`,
    [fixture.tenantId, fixture.organizationId, installationId, plannerRole],
  );
  const plannerUrl = new URL('postgresql://localhost/postgres');
  plannerUrl.username = plannerRole;
  plannerUrl.password = plannerPassword;
  plannerUrl.searchParams.set('host', String(fixture.owner.options.host));
  plannerUrl.searchParams.set('port', String(fixture.owner.options.port));
  plannerUrl.searchParams.set('options', '-c search_path=public');
  const connectionString = plannerUrl.toString();
  const store = openInstallationControlDatabase({
    connectionString,
    schema: fixture.schema,
  });
  const initial = await store.read();
  expect(initial).toMatchObject({
    app: 'planner',
    githubAppId: '202',
    githubInstallationId: '102',
    revision: '0',
    state: 'active',
  });
  const observation: LifecycleControlObservation = {
    state: 'active',
    installationId: '102',
    appId: '202',
    accountId: '42',
    suspendedAt: null,
    repositories: [primaryRepo, secondaryRepo],
  };
  expect(
    await store.apply({
      deliveryId: activationDeliveryId,
      expectedRevision: initial.revision,
      expectedBinding: initial,
      observation,
    }),
  ).toEqual({ status: 'applied', revision: '1', state: 'active' });
  const before = await store.read();
  return { installationId, activationDeliveryId, connectionString, before, store };
}

async function assertPlannerUnchanged(fixture: Fixture, planner: PlannerContext) {
  expect(await planner.store.read()).toEqual(planner.before);
  expect(await queryState(fixture, planner.installationId)).toEqual([
    { revision: '1', state: 'active' },
  ]);
  const receipts = await queryReceipts(fixture, planner.installationId);
  expect(receipts).toHaveLength(1);
  expect(receipts[0]).toMatchObject({
    delivery_id: planner.activationDeliveryId,
    expected_revision: '0',
    revision: '1',
    state: 'active',
  });
  expect(await queryBindings(fixture, planner.installationId)).toEqual([
    {
      app_namespace: 'planner',
      github_repo_id: primaryRepo.id,
      full_name: primaryRepo.fullName,
      default_branch: primaryRepo.defaultBranch,
      archived: primaryRepo.archived,
    },
    {
      app_namespace: 'planner',
      github_repo_id: secondaryRepo.id,
      full_name: secondaryRepo.fullName,
      default_branch: secondaryRepo.defaultBranch,
      archived: secondaryRepo.archived,
    },
  ]);
}

function buildConflictingCandidates(
  fixture: Fixture,
  captured: LifecycleControlBinding,
  sharedDeliveryId: string,
): readonly [Candidate, Candidate] {
  const suspension: Candidate = {
    kind: 'suspension',
    expectedState: 'suspended',
    request: {
      deliveryId: sharedDeliveryId,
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
      deliveryId: sharedDeliveryId,
      expectedRevision: captured.revision,
      expectedBinding: captured,
      observation: fixture.observation({
        repositories: [primaryRepo, secondaryRepo],
      }),
    },
  };
  return [suspension, metadata] as const;
}

async function assertReviewScopeForRevision1(fixture: Fixture, winner: Candidate) {
  if (winner.kind === 'suspension') {
    expect(await queryBindings(fixture, fixture.installationId)).toEqual([]);
    expect(await queryRoutes(fixture, fixture.installationId)).toEqual([]);
    expect(await querySuspendedAt(fixture, fixture.installationId)).not.toBeNull();
  } else {
    expect(await queryBindings(fixture, fixture.installationId)).toEqual([
      {
        app_namespace: 'review',
        github_repo_id: primaryRepo.id,
        full_name: primaryRepo.fullName,
        default_branch: primaryRepo.defaultBranch,
        archived: primaryRepo.archived,
      },
      {
        app_namespace: 'review',
        github_repo_id: secondaryRepo.id,
        full_name: secondaryRepo.fullName,
        default_branch: secondaryRepo.defaultBranch,
        archived: secondaryRepo.archived,
      },
    ]);
    expect(await querySuspendedAt(fixture, fixture.installationId)).toBeNull();
  }
}

async function verifyWinnerAndReopenedRetries(
  fixture: Fixture,
  firstStore: Store,
  secondStore: Store,
  planner: PlannerContext,
  sharedDeliveryId: string,
  winner: Candidate,
  loser: Candidate,
) {
  // Verify revision 1 state, durable receipt contents, hash and review scope.
  expect(await firstStore.read()).toMatchObject({ state: winner.expectedState, revision: '1' });
  expect(await queryState(fixture, fixture.installationId)).toEqual([
    { revision: '1', state: winner.expectedState },
  ]);

  const receiptsAfterWin = await queryReceipts(fixture, fixture.installationId);
  expect(receiptsAfterWin).toHaveLength(1);
  expect(receiptsAfterWin[0]).toMatchObject({
    delivery_id: sharedDeliveryId,
    expected_revision: '0',
    revision: '1',
    state: winner.expectedState,
    observation: winner.request.observation,
  });
  expect(receiptsAfterWin[0]?.observation_sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(receiptsAfterWin[0]?.observation_sha256).toBe(receiptsAfterWin[0]?.computed_sha256);

  await assertReviewScopeForRevision1(fixture, winner);
  await assertPlannerUnchanged(fixture, planner);

  // Only an exact replay converges; the conflicting observation stays rejected.
  expect(await secondStore.apply(winner.request)).toEqual({
    status: 'replayed',
    revision: '1',
    state: winner.expectedState,
  });
  await expect(firstStore.apply(loser.request)).rejects.toMatchObject({ reason: 'unavailable' });

  expect(await queryReceipts(fixture, fixture.installationId)).toHaveLength(1);
  expect(await queryState(fixture, fixture.installationId)).toEqual([
    { revision: '1', state: winner.expectedState },
  ]);
  await assertPlannerUnchanged(fixture, planner);

  // Advance to revision 2 with a fresh delivery moving to the opposite state.
  const rev1Binding = await firstStore.read();
  const advanceDeliveryId = randomUUID();
  const advanceObservation =
    winner.kind === 'suspension'
      ? fixture.observation({ repositories: [primaryRepo] })
      : fixture.observation({
          state: 'suspended',
          suspendedAt: '2026-11-14T12:00:00.000Z',
          repositories: [],
        });
  const expectedRev2State = winner.kind === 'suspension' ? 'active' : 'suspended';

  expect(
    await firstStore.apply({
      deliveryId: advanceDeliveryId,
      expectedRevision: rev1Binding.revision,
      expectedBinding: rev1Binding,
      observation: advanceObservation,
    }),
  ).toEqual({ status: 'applied', revision: '2', state: expectedRev2State });

  // Close and reopen all control stores before repeating both retries.
  await firstStore.close();
  await secondStore.close();
  await planner.store.close();

  const reopenedFirst = fixture.store();
  const reopenedSecond = fixture.store();
  planner.store = openInstallationControlDatabase({
    connectionString: planner.connectionString,
    schema: fixture.schema,
  });

  // Exact replay returns the historical revision 1 result without reverting revision 2.
  expect(await reopenedSecond.apply(winner.request)).toEqual({
    status: 'replayed',
    revision: '1',
    state: winner.expectedState,
  });
  // Conflicting payload under the same delivery ID is still rejected.
  await expect(reopenedFirst.apply(loser.request)).rejects.toMatchObject({
    reason: 'unavailable',
  });

  // Current lifecycle state and scope remain at revision 2.
  expect(await reopenedFirst.read()).toMatchObject({
    revision: '2',
    state: expectedRev2State,
  });
  expect(await queryState(fixture, fixture.installationId)).toEqual([
    { revision: '2', state: expectedRev2State },
  ]);

  if (expectedRev2State === 'active') {
    expect(await queryBindings(fixture, fixture.installationId)).toEqual([
      {
        app_namespace: 'review',
        github_repo_id: primaryRepo.id,
        full_name: primaryRepo.fullName,
        default_branch: primaryRepo.defaultBranch,
        archived: primaryRepo.archived,
      },
    ]);
    expect(await querySuspendedAt(fixture, fixture.installationId)).toBeNull();
  } else {
    expect(await queryBindings(fixture, fixture.installationId)).toEqual([]);
    expect(await queryRoutes(fixture, fixture.installationId)).toEqual([]);
    expect(await querySuspendedAt(fixture, fixture.installationId)).not.toBeNull();
  }

  // Receipt audit retains only the winning revision 1 observation and revision 2 advance.
  const receiptsFinal = await queryReceipts(fixture, fixture.installationId);
  expect(receiptsFinal).toHaveLength(2);
  expect(receiptsFinal[0]).toMatchObject({
    delivery_id: sharedDeliveryId,
    expected_revision: '0',
    revision: '1',
    state: winner.expectedState,
    observation: winner.request.observation,
  });
  expect(receiptsFinal[0]?.observation_sha256).toBe(receiptsFinal[0]?.computed_sha256);
  expect(receiptsFinal[1]).toMatchObject({
    delivery_id: advanceDeliveryId,
    expected_revision: '1',
    revision: '2',
    state: expectedRev2State,
    observation: advanceObservation,
  });
  expect(receiptsFinal[1]?.observation_sha256).toBe(receiptsFinal[1]?.computed_sha256);

  // Independent planner binding remains untouched across the whole sequence.
  await assertPlannerUnchanged(fixture, planner);
}

describe.skipIf(!enabled)('installation conflicting retries', () => {
  it('records only the winning observation when suspension and metadata race with the same delivery ID', async () => {
    const fixture = await startInstallationLifecycleFixture();
    let planner: PlannerContext | undefined;
    try {
      planner = await provisionPlannerBinding(fixture);
      const firstStore = fixture.store();
      const secondStore = fixture.store();
      const captured = await firstStore.read();
      expect(captured).toMatchObject({ state: 'active', revision: '0' });

      const sharedDeliveryId = randomUUID();
      const [suspension, metadata] = buildConflictingCandidates(
        fixture,
        captured,
        sharedDeliveryId,
      );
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

      await verifyWinnerAndReopenedRetries(
        fixture,
        firstStore,
        secondStore,
        planner,
        sharedDeliveryId,
        winner,
        loser,
      );
    } finally {
      await planner?.store.close();
      await fixture.close();
    }
  }, 60_000);

  it.each(['suspension-first', 'metadata-first'] as const)(
    'rejects the conflicting observation under the same delivery ID deterministically for %s',
    async (order) => {
      const fixture = await startInstallationLifecycleFixture();
      let planner: PlannerContext | undefined;
      try {
        planner = await provisionPlannerBinding(fixture);
        const firstStore = fixture.store();
        const secondStore = fixture.store();
        const captured = await firstStore.read();
        expect(captured).toMatchObject({ state: 'active', revision: '0' });

        const sharedDeliveryId = randomUUID();
        const [suspension, metadata] = buildConflictingCandidates(
          fixture,
          captured,
          sharedDeliveryId,
        );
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

        await verifyWinnerAndReopenedRetries(
          fixture,
          firstStore,
          secondStore,
          planner,
          sharedDeliveryId,
          winner,
          loser,
        );
      } finally {
        await planner?.store.close();
        await fixture.close();
      }
    },
    60_000,
  );
});
