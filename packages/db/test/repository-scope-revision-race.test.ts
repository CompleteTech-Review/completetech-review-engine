import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  InstallationControlDatabaseError,
  type LifecycleControlObservation,
} from '../src/installation-lifecycle.js';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';

function startTogether<T>(
  operations: [() => Promise<T>, () => Promise<T>],
): [Promise<T>, Promise<T>] {
  let readyCount = 0;
  let release!: () => void;
  let bothReady!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    bothReady = resolve;
  });
  const start = async (operation: () => Promise<T>) => {
    readyCount += 1;
    if (readyCount === operations.length) bothReady();
    await gate;
    return operation();
  };
  const pair: [Promise<T>, Promise<T>] = [start(operations[0]), start(operations[1])];
  void ready.then(release);
  return pair;
}

function repo(id: string, fullName: string) {
  return {
    id,
    ownerId: '42',
    fullName,
    defaultBranch: 'main',
    archived: false,
  };
}

interface BoundRepositoryRow {
  id: string;
  github_repo_id: string;
  full_name: string;
}

async function readBoundRepositories(
  fixture: Awaited<ReturnType<typeof startInstallationLifecycleFixture>>,
): Promise<BoundRepositoryRow[]> {
  const result = await fixture.admin.query<BoundRepositoryRow>(
    `SELECT r.id, r.github_repo_id::text, r.full_name
     FROM "${fixture.schema}".repository_installation_bindings b
     JOIN "${fixture.schema}".repositories r
       ON r.id = b.repository_id AND r.tenant_id = b.tenant_id
     WHERE b.tenant_id = $1 AND b.installation_id = $2
     ORDER BY r.github_repo_id`,
    [fixture.tenantId, fixture.installationId],
  );
  return result.rows;
}

describe.skipIf(!enabled)('repository scope revision race', () => {
  it('commits one competing authoritative inventory and preserves rename identity across replay', async () => {
    const fixture = await startInstallationLifecycleFixture();
    try {
      const firstStore = fixture.store();
      const secondStore = fixture.store();

      const initial = await firstStore.read();
      expect(initial).toMatchObject({ state: 'active', revision: '0' });

      const seedDeliveryId = randomUUID();
      const seedObservation = fixture.observation({
        repositories: [
          repo('301', 'installation-org/alpha'),
          repo('302', 'installation-org/beta'),
          repo('303', 'installation-org/gamma'),
        ],
      });
      expect(
        await firstStore.apply({
          deliveryId: seedDeliveryId,
          expectedRevision: initial.revision,
          expectedBinding: initial,
          observation: seedObservation,
        }),
      ).toEqual({ status: 'applied', revision: '1', state: 'active' });

      const seededRows = await readBoundRepositories(fixture);
      expect(seededRows.map((r) => [r.github_repo_id, r.full_name])).toEqual([
        ['301', 'installation-org/alpha'],
        ['302', 'installation-org/beta'],
        ['303', 'installation-org/gamma'],
      ]);
      const alphaId = seededRows.find((r) => r.github_repo_id === '301')!.id;
      const betaId = seededRows.find((r) => r.github_repo_id === '302')!.id;
      const gammaId = seededRows.find((r) => r.github_repo_id === '303')!.id;

      // Both restricted stores must observe the same baseline revision before either applies.
      const [firstBinding, secondBinding] = await Promise.all([
        firstStore.read(),
        secondStore.read(),
      ]);
      expect(firstBinding).toMatchObject({ state: 'active', revision: '1' });
      expect(secondBinding).toEqual(firstBinding);

      const candidates: ReadonlyArray<{
        label: 'A' | 'B';
        deliveryId: string;
        observation: LifecycleControlObservation;
        expectedBound: readonly BoundRepositoryRow[];
        removedRepoId: string;
      }> = [
        {
          label: 'A',
          deliveryId: randomUUID(),
          observation: fixture.observation({
            repositories: [
              repo('301', 'installation-org/alpha-a'),
              repo('302', 'installation-org/beta'),
            ],
          }),
          expectedBound: [
            { id: alphaId, github_repo_id: '301', full_name: 'installation-org/alpha-a' },
            { id: betaId, github_repo_id: '302', full_name: 'installation-org/beta' },
          ],
          removedRepoId: '303',
        },
        {
          label: 'B',
          deliveryId: randomUUID(),
          observation: fixture.observation({
            repositories: [
              repo('301', 'installation-org/alpha-b'),
              repo('303', 'installation-org/gamma'),
            ],
          }),
          expectedBound: [
            { id: alphaId, github_repo_id: '301', full_name: 'installation-org/alpha-b' },
            { id: gammaId, github_repo_id: '303', full_name: 'installation-org/gamma' },
          ],
          removedRepoId: '302',
        },
      ];
      expect(candidates[0]!.deliveryId).not.toBe(candidates[1]!.deliveryId);

      const settled = await Promise.allSettled(
        startTogether([
          () =>
            firstStore.apply({
              deliveryId: candidates[0]!.deliveryId,
              expectedRevision: firstBinding.revision,
              expectedBinding: firstBinding,
              observation: candidates[0]!.observation,
            }),
          () =>
            secondStore.apply({
              deliveryId: candidates[1]!.deliveryId,
              expectedRevision: secondBinding.revision,
              expectedBinding: secondBinding,
              observation: candidates[1]!.observation,
            }),
        ]),
      );

      const fulfilled = settled
        .map((outcome, index) => ({ outcome, candidate: candidates[index]! }))
        .filter((entry) => entry.outcome.status === 'fulfilled');
      const rejected = settled
        .map((outcome, index) => ({ outcome, candidate: candidates[index]! }))
        .filter((entry) => entry.outcome.status === 'rejected');

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);

      const winner = fulfilled[0]!.candidate;
      const loser = rejected[0]!.candidate;
      expect((fulfilled[0]!.outcome as PromiseFulfilledResult<unknown>).value).toEqual({
        status: 'applied',
        revision: '2',
        state: 'active',
      });
      const loserError = (rejected[0]!.outcome as PromiseRejectedResult).reason;
      expect(loserError).toBeInstanceOf(InstallationControlDatabaseError);
      expect(loserError).toMatchObject({ reason: 'unavailable' });

      // Readback from both stores and SQL must match the winning revision and membership.
      const expectedAfterRaceBinding = { ...firstBinding, revision: '2', state: 'active' };
      expect(await firstStore.read()).toEqual(expectedAfterRaceBinding);
      expect(await secondStore.read()).toEqual(expectedAfterRaceBinding);

      const boundAfterRace = await readBoundRepositories(fixture);
      expect(boundAfterRace).toEqual(winner.expectedBound);
      expect(boundAfterRace.some((r) => r.github_repo_id === winner.removedRepoId)).toBe(false);
      expect(boundAfterRace.find((r) => r.github_repo_id === '301')?.id).toBe(alphaId);

      const receiptsAfterRace = await fixture.admin.query<{
        delivery_id: string;
        expected_revision: string;
        revision: string;
        state: string;
      }>(
        `SELECT delivery_id, expected_revision::text, revision::text, state
         FROM "${fixture.schema}".installation_lifecycle_receipts
         ORDER BY revision`,
      );
      expect(receiptsAfterRace.rows).toEqual([
        {
          delivery_id: seedDeliveryId,
          expected_revision: '0',
          revision: '1',
          state: 'active',
        },
        {
          delivery_id: winner.deliveryId,
          expected_revision: '1',
          revision: '2',
          state: 'active',
        },
      ]);
      expect(receiptsAfterRace.rows.some((r) => r.delivery_id === loser.deliveryId)).toBe(false);

      // Recapture current state and apply a fresh removal keeping only the renamed repository.
      const recaptured = await secondStore.read();
      expect(recaptured).toEqual(expectedAfterRaceBinding);

      const winnerRenamedRepo = winner.observation.repositories.find((r) => r.id === '301')!;
      const removalDeliveryId = randomUUID();
      const removalObservation = fixture.observation({
        repositories: [winnerRenamedRepo],
      });
      expect(
        await firstStore.apply({
          deliveryId: removalDeliveryId,
          expectedRevision: recaptured.revision,
          expectedBinding: recaptured,
          observation: removalObservation,
        }),
      ).toEqual({ status: 'applied', revision: '3', state: 'active' });

      const expectedFinalBound: BoundRepositoryRow[] = [
        { id: alphaId, github_repo_id: '301', full_name: winnerRenamedRepo.fullName },
      ];
      expect(await readBoundRepositories(fixture)).toEqual(expectedFinalBound);

      // Replaying the winning receipt returns its original durable result without restoring scope.
      expect(
        await secondStore.apply({
          deliveryId: winner.deliveryId,
          expectedRevision: firstBinding.revision,
          expectedBinding: firstBinding,
          observation: winner.observation,
        }),
      ).toEqual({ status: 'replayed', revision: '2', state: 'active' });

      expect(await firstStore.read()).toEqual({
        ...recaptured,
        revision: '3',
        state: 'active',
      });
      expect(await readBoundRepositories(fixture)).toEqual(expectedFinalBound);

      const finalReceipts = await fixture.admin.query<{
        delivery_id: string;
        expected_revision: string;
        revision: string;
        state: string;
      }>(
        `SELECT delivery_id, expected_revision::text, revision::text, state
         FROM "${fixture.schema}".installation_lifecycle_receipts
         ORDER BY revision`,
      );
      expect(finalReceipts.rows).toEqual([
        {
          delivery_id: seedDeliveryId,
          expected_revision: '0',
          revision: '1',
          state: 'active',
        },
        {
          delivery_id: winner.deliveryId,
          expected_revision: '1',
          revision: '2',
          state: 'active',
        },
        {
          delivery_id: removalDeliveryId,
          expected_revision: '2',
          revision: '3',
          state: 'active',
        },
      ]);

      const finalState = await fixture.admin.query<{ revision: string; state: string }>(
        `SELECT revision::text, state
         FROM "${fixture.schema}".installation_lifecycle_state
         WHERE installation_id = $1`,
        [fixture.installationId],
      );
      expect(finalState.rows).toEqual([{ revision: '3', state: 'active' }]);
    } finally {
      await fixture.close();
    }
  });
});
