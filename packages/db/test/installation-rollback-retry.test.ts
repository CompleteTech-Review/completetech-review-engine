import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { startInstallationLifecycleFixture } from './support/installation-lifecycle-fixture.js';

const enabled =
  process.env['DB_TESTS_REQUIRED'] === '1' || process.env['CTR_FIXTURE_TESTS'] === '1';

const repositories = [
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
    defaultBranch: 'main',
    archived: false,
  },
] as const;

describe.skipIf(!enabled)('installation lifecycle rollback and retry', () => {
  it('rolls back suspension changes when receipt insertion fails and accepts a clean retry', async () => {
    const fixture = await startInstallationLifecycleFixture();
    const triggerName = `fail_receipt_${randomUUID().replaceAll('-', '')}`;
    let triggerInstalled = false;
    try {
      const initialStore = fixture.store();
      const initialBinding = await initialStore.read();
      const activationDeliveryId = randomUUID();
      expect(
        await initialStore.apply({
          deliveryId: activationDeliveryId,
          expectedRevision: initialBinding.revision,
          expectedBinding: initialBinding,
          observation: fixture.observation({ repositories: [...repositories] }),
        }),
      ).toEqual({ status: 'applied', revision: '1', state: 'active' });

      const plannerInstallationId = randomUUID();
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".installations
         (id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id)
         VALUES($1,$2,$3,102,'planner','planner',202)`,
        [plannerInstallationId, fixture.tenantId, fixture.organizationId],
      );
      await fixture.admin.query(
        `INSERT INTO "${fixture.schema}".repository_installation_bindings
         (tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id)
         SELECT r.tenant_id,r.id,$1,$2,'planner',202 FROM "${fixture.schema}".repositories r
         WHERE r.tenant_id=$3 AND r.github_repo_id=301`,
        [plannerInstallationId, fixture.organizationId, fixture.tenantId],
      );

      const snapshot = async () => {
        const result = await fixture.admin.query(
          `SELECT
             (SELECT jsonb_build_object('revision',s.revision::text,'state',s.state)
              FROM "${fixture.schema}".installation_lifecycle_state s
              WHERE s.tenant_id=$1 AND s.installation_id=$2) AS lifecycle,
             (SELECT suspended_at::text FROM "${fixture.schema}".installations
              WHERE tenant_id=$1 AND id=$2) AS suspended_at,
             (SELECT jsonb_agg(jsonb_build_object(
                'repo',r.github_repo_id::text,'archived',r.archived,
                'review',EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b
                  WHERE b.tenant_id=r.tenant_id AND b.repository_id=r.id AND b.app_namespace='review'),
                'planner',EXISTS(SELECT 1 FROM "${fixture.schema}".repository_installation_bindings b
                  WHERE b.tenant_id=r.tenant_id AND b.repository_id=r.id AND b.app_namespace='planner'))
                ORDER BY r.github_repo_id)
              FROM "${fixture.schema}".repositories r WHERE r.tenant_id=$1) AS repositories,
             (SELECT count(*)::int FROM "${fixture.schema}".installation_lifecycle_receipts
              WHERE tenant_id=$1 AND installation_id=$2) AS receipts,
             (SELECT count(*)::int FROM "${fixture.schema}".webhook_installation_routes
              WHERE tenant_id=$1 AND installation_id=$2) AS review_routes`,
          [fixture.tenantId, fixture.installationId],
        );
        return result.rows[0];
      };
      const before = await snapshot();
      expect(before).toMatchObject({
        lifecycle: { revision: '1', state: 'active' },
        suspended_at: null,
        receipts: 1,
        review_routes: 1,
      });
      expect(before?.repositories).toEqual([
        { repo: '301', archived: false, review: true, planner: true },
        { repo: '302', archived: false, review: true, planner: false },
      ]);

      const failedDeliveryId = randomUUID();
      await fixture.admin.query(
        `CREATE FUNCTION "${fixture.schema}".${triggerName}() RETURNS trigger
         LANGUAGE plpgsql SET search_path=pg_catalog AS $$
         BEGIN
           IF NEW.delivery_id = '${failedDeliveryId}'::uuid THEN
             RAISE EXCEPTION 'fixture receipt insertion failure';
           END IF;
           RETURN NEW;
         END $$`,
      );
      await fixture.admin.query(
        `CREATE TRIGGER ${triggerName} BEFORE INSERT ON "${fixture.schema}".installation_lifecycle_receipts
         FOR EACH ROW EXECUTE FUNCTION "${fixture.schema}".${triggerName}()`,
      );
      triggerInstalled = true;

      const suspension = {
        deliveryId: failedDeliveryId,
        expectedRevision: '1',
        expectedBinding: await initialStore.read(),
        observation: fixture.observation({
          state: 'suspended' as const,
          suspendedAt: '2026-12-10T12:00:00.000Z',
          repositories: [],
        }),
      };
      await expect(initialStore.apply(suspension)).rejects.toMatchObject({ reason: 'unavailable' });
      expect(await snapshot()).toEqual(before);

      await fixture.admin.query(
        `DROP TRIGGER ${triggerName} ON "${fixture.schema}".installation_lifecycle_receipts`,
      );
      await fixture.admin.query(`DROP FUNCTION "${fixture.schema}".${triggerName}()`);
      triggerInstalled = false;

      const retryStore = fixture.store();
      expect(await retryStore.read()).toEqual(suspension.expectedBinding);
      expect(await retryStore.apply(suspension)).toEqual({
        status: 'applied',
        revision: '2',
        state: 'suspended',
      });
      const afterRetry = await snapshot();
      expect(afterRetry).toMatchObject({
        lifecycle: { revision: '2', state: 'suspended' },
        suspended_at: expect.any(String),
        receipts: 2,
        review_routes: 0,
      });
      expect(afterRetry?.repositories).toEqual([
        { repo: '301', archived: false, review: false, planner: true },
        { repo: '302', archived: false, review: false, planner: false },
      ]);
      expect(await retryStore.apply(suspension)).toEqual({
        status: 'replayed',
        revision: '2',
        state: 'suspended',
      });
      expect(await snapshot()).toEqual(afterRetry);
    } finally {
      if (triggerInstalled) {
        await fixture.admin.query(
          `DROP TRIGGER IF EXISTS ${triggerName} ON "${fixture.schema}".installation_lifecycle_receipts`,
        );
        await fixture.admin.query(`DROP FUNCTION IF EXISTS "${fixture.schema}".${triggerName}()`);
      }
      await fixture.close();
    }
  }, 60_000);
});
