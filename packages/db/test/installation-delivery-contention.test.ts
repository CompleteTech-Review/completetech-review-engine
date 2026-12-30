import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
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

describe.skipIf(!enabled)('installation delivery contention', () => {
  it('commits one suspension and reactivation receipt under concurrent same-revision delivery', async () => {
    const fixture = await startInstallationLifecycleFixture();
    try {
      const firstStore = fixture.store();
      const secondStore = fixture.store();
      const captured = await firstStore.read();
      expect(captured).toMatchObject({ state: 'active', revision: '0' });

      const suspension = {
        deliveryId: randomUUID(),
        expectedRevision: captured.revision,
        expectedBinding: captured,
        observation: fixture.observation({
          state: 'suspended',
          suspendedAt: '2026-11-13T12:00:00.000Z',
          repositories: [],
        }),
      };
      const suspended = await Promise.all(
        startTogether([() => firstStore.apply(suspension), () => secondStore.apply(suspension)]),
      );
      expect(suspended).toContainEqual({ status: 'applied', revision: '1', state: 'suspended' });
      expect(suspended).toContainEqual({ status: 'replayed', revision: '1', state: 'suspended' });
      expect(await firstStore.read()).toMatchObject({ state: 'suspended', revision: '1' });

      const suspendedBinding = await secondStore.read();
      const reactivation = {
        deliveryId: randomUUID(),
        expectedRevision: suspendedBinding.revision,
        expectedBinding: suspendedBinding,
        observation: fixture.observation(),
      };
      const reactivated = await Promise.all(
        startTogether([
          () => firstStore.apply(reactivation),
          () => secondStore.apply(reactivation),
        ]),
      );
      expect(reactivated).toContainEqual({ status: 'applied', revision: '2', state: 'active' });
      expect(reactivated).toContainEqual({ status: 'replayed', revision: '2', state: 'active' });

      // A receipt replay is answered from its original durable result even though
      // that result is older than the current binding; it must not reapply it.
      expect(await secondStore.apply(suspension)).toEqual({
        status: 'replayed',
        revision: '1',
        state: 'suspended',
      });
      expect(await firstStore.read()).toMatchObject({ state: 'active', revision: '2' });

      const receipts = await fixture.admin.query(
        `SELECT delivery_id,revision,state FROM "${fixture.schema}".installation_lifecycle_receipts ORDER BY revision`,
      );
      expect(receipts.rows).toEqual([
        { delivery_id: suspension.deliveryId, revision: '1', state: 'suspended' },
        { delivery_id: reactivation.deliveryId, revision: '2', state: 'active' },
      ]);
      const lifecycle = await fixture.admin.query(
        `SELECT revision::text,state FROM "${fixture.schema}".installation_lifecycle_state WHERE installation_id=$1`,
        [fixture.installationId],
      );
      expect(lifecycle.rows).toEqual([{ revision: '2', state: 'active' }]);
    } finally {
      await fixture.close();
    }
  });
});
