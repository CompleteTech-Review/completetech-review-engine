import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { readPlannerScope } from '../src/planner-scope-reader.js';
import type { TenantDatabase, TenantQueries } from '../src/tenant-database.js';
import { plannerHash, startPlannerFixture } from './support/planner-fixture.js';

describe('planner scope reader binding', () => {
  it('captures the input before the transaction callback runs', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    let release!: () => void;
    const ready = new Promise<void>((resolve) => {
      release = resolve;
    });
    const transaction = vi.fn(
      async (_tenant: string, operation: (tx: TenantQueries) => Promise<unknown>) => {
        await ready;
        return operation({ query } as unknown as TenantQueries);
      },
    );
    const db = { transaction } as unknown as TenantDatabase;
    const input = {
      tenantId: randomUUID(),
      repositoryId: randomUUID(),
      sessionId: randomUUID(),
      version: 1,
    };
    const original = { ...input };
    const first = readPlannerScope(db, input);
    Object.assign(input, {
      tenantId: randomUUID(),
      repositoryId: randomUUID(),
      sessionId: randomUUID(),
      version: 2,
    });
    const second = readPlannerScope(db, input);
    const changed = { ...input };
    release();
    await Promise.all([first, second]);

    expect(transaction.mock.calls.map(([tenant]) => tenant)).toEqual([
      original.tenantId,
      changed.tenantId,
    ]);
    expect(query.mock.calls.map(([, values]) => values)).toEqual([
      [original.tenantId, original.repositoryId, original.sessionId, original.version],
      [changed.tenantId, changed.repositoryId, changed.sessionId, changed.version],
    ]);
  });
  it('binds all verified identifiers and the exact version in one tenant transaction', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const transaction = vi.fn(
      async (_tenant: string, operation: (tx: TenantQueries) => Promise<unknown>) =>
        operation({ query } as unknown as TenantQueries),
    );
    const db = { transaction } as unknown as TenantDatabase;
    const input = {
      tenantId: randomUUID(),
      repositoryId: randomUUID(),
      sessionId: randomUUID(),
      version: 7,
    };
    expect(await readPlannerScope(db, input)).toBeNull();
    expect(transaction).toHaveBeenCalledWith(input.tenantId, expect.any(Function));
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, values] = query.mock.calls[0]!;
    expect(values).toEqual([input.tenantId, input.repositoryId, input.sessionId, input.version]);
    expect(sql).toMatch(/s\.tenant_id\s*=\s*\$1/);
    expect(sql).toMatch(/s\.repository_id\s*=\s*\$2/);
    expect(sql).toMatch(/s\.id\s*=\s*\$3/);
    expect(sql).toMatch(/d\.version\s*=\s*\$4/);
    expect(sql).toMatch(/kind\s*=\s*'seal'/);
  });
  it('propagates database failures', async () => {
    const db = {
      transaction: vi.fn().mockRejectedValue(new Error('unavailable')),
    } as unknown as TenantDatabase;
    await expect(
      readPlannerScope(db, {
        tenantId: randomUUID(),
        repositoryId: randomUUID(),
        sessionId: randomUUID(),
        version: 1,
      }),
    ).rejects.toThrow('unavailable');
  });
});

describe.skipIf(process.env['CTR_FIXTURE_TESTS'] !== '1')(
  'sealed scope reader with PostgreSQL',
  () => {
    let f: Awaited<ReturnType<typeof startPlannerFixture>>;
    beforeAll(async () => {
      f = await startPlannerFixture();
    }, 30_000);
    afterAll(async () => {
      await f?.close();
    }, 15_000);
    it('reads only the selected sealed retained version within tenant and repository', async () => {
      const b = await f.seedBinding();
      const otherTenant = await f.seedBinding();
      const otherRepo = await f.seedBinding({ tenantId: b.tenantId });
      const manual = await f.store.putPreview(f.previewInput(b));
      const q = (sql: string, values: unknown[] = []) => f.postgres.admin.query(sql, values);
      const t = f.table;
      for (const table of ['planner_scope_drafts', 'planner_scope_posts']) {
        await q(`GRANT SELECT ON ${t(table)} TO planner_fixture_service`);
      }
      const interviewId = (
        await q(
          `INSERT INTO ${t('planner_interviews')} (tenant_id,session_id,repository_id,session_key,round_limit) VALUES ($1,$2,$3,'reader',1) RETURNING id`,
          [b.tenantId, manual.sessionId, b.repositoryId],
        )
      ).rows[0].id as string;
      const create = async (summary: string, seal: boolean) => {
        const projection = {
          interview_id: interviewId,
          summary,
          requirements: [],
          recommendations: [],
          verifier_checks: [],
        };
        const document = (
          await q('SELECT $1::jsonb::text AS document', [JSON.stringify(projection)])
        ).rows[0].document as string;
        const draft = await f.store.putPreview({
          ...f.previewInput(b),
          documentJson: document,
          contentHash: plannerHash(document),
        });
        const draftId = (
          await q(
            `SELECT id FROM ${t('planner_drafts')} WHERE tenant_id=$1 AND session_id=$2 AND version=$3`,
            [b.tenantId, manual.sessionId, draft.version],
          )
        ).rows[0].id as string;
        await q(
          `INSERT INTO ${t('planner_scope_drafts')} (tenant_id,draft_id,session_id,interview_id,summary) VALUES ($1,$2,$3,$4,$5)`,
          [b.tenantId, draftId, manual.sessionId, interviewId, summary],
        );
        if (seal)
          await q(
            `INSERT INTO ${t('planner_scope_posts')} (tenant_id,draft_id,kind) VALUES ($1,$2,'seal')`,
            [b.tenantId, draftId],
          );
        return { draft, draftId, projection };
      };
      const first = await create('First', true);
      const second = await create('Second', true);
      const pending = await create('Pending', false);
      const input = {
        tenantId: b.tenantId,
        repositoryId: b.repositoryId,
        sessionId: manual.sessionId,
        version: first.draft.version,
      };
      for (const item of [first, second]) {
        expect(
          await readPlannerScope(f.database, { ...input, version: item.draft.version }),
        ).toEqual({
          draftId: item.draftId,
          sessionId: manual.sessionId,
          version: item.draft.version,
          contentHash: item.draft.contentHash,
          scope: item.projection,
        });
      }
      for (const denied of [
        { ...input, tenantId: otherTenant.tenantId },
        { ...input, repositoryId: otherRepo.repositoryId },
        { ...input, sessionId: randomUUID() },
        { ...input, version: 999 },
        { ...input, version: pending.draft.version },
        { ...input, version: manual.version },
      ])
        expect(await readPlannerScope(f.database, denied)).toBeNull();
    }, 30_000);
  },
);
