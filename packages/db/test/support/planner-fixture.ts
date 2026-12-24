import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../../src/migrations.js';
import { openTenantDatabase } from '../../src/tenant-database.js';
import {
  createPlannerStore,
  type PlannerDecisionInput,
  type PlannerDraft,
  type PlannerReplyBodies,
} from '../../src/planner-store.js';
import { startDisposablePostgres } from './disposable-postgres.js';

export interface PlannerFixtureBinding {
  readonly tenantId: string;
  readonly organizationId: string;
  readonly repositoryId: string;
  readonly installationId: string;
  readonly githubAppId: number;
  readonly githubInstallationId: number;
  readonly githubRepositoryId: number;
  readonly owner: string;
  readonly repo: string;
  readonly app: 'planner' | 'review';
}

export const plannerHash = (value: string | Uint8Array): string =>
  createHash('sha256').update(value).digest('hex');

const replyBodies: PlannerReplyBodies = {
  dry_run_authorized: 'Dry-run authorization recorded. No plan-write approval exists.',
  dry_run_ready: 'Dry run: zero issues, labels, milestones or Projects were created.',
  denied: 'Dry-run authorization denied.',
  stale: 'The preview or command is stale; no plan-write approval exists.',
  help: 'Use a supported planner command with an explicit preview version and hash.',
  unsupported: 'That planner operation is unavailable.',
  permission_unavailable: 'Live permission verification is unavailable.',
};

/** A unique owned database; no administrative pool is passed to production code. */
export async function startPlannerFixture() {
  const postgres = await startDisposablePostgres();
  let database: ReturnType<typeof openTenantDatabase> | undefined;
  try {
    const schema = postgres.schema;
    const table = (name: string) => '"' + schema + '"."' + name + '"';
    await runMigrations(postgres.worker, {
      directory: fileURLToPath(new URL('../../migrations/', import.meta.url)),
      schema,
    });
    const password = randomUUID();
    await postgres.admin.query(
      "CREATE ROLE planner_fixture_service LOGIN PASSWORD '" + password + "'",
    );
    await postgres.admin.query('GRANT USAGE ON SCHEMA "' + schema + '" TO planner_fixture_service');
    for (const name of [
      'tenants',
      'installations',
      'repositories',
      'repository_installation_bindings',
      'webhook_deliveries',
      'webhook_outbox',
    ]) {
      await postgres.admin.query('GRANT SELECT ON ' + table(name) + ' TO planner_fixture_service');
    }
    // PostgreSQL row-locking SELECT requires UPDATE privilege. Identity/lifecycle
    // columns remain guarded by the operator-only triggers from migration0023.
    for (const name of ['installations', 'repositories']) {
      await postgres.admin.query(
        'GRANT UPDATE(id) ON ' + table(name) + ' TO planner_fixture_service',
      );
    }
    await postgres.admin.query(
      'GRANT UPDATE(repository_id) ON ' +
        table('repository_installation_bindings') +
        ' TO planner_fixture_service',
    );
    for (const name of [
      'planner_sessions',
      'planner_drafts',
      'planner_attempts',
      'planner_delivery_observations',
      'planner_dry_run_authorizations',
      'planner_receipts',
      'planner_ignored_deliveries',
      'planner_send_resolutions',
      'planner_comment_fences',
    ]) {
      await postgres.admin.query(
        'GRANT SELECT,INSERT,UPDATE,DELETE ON ' + table(name) + ' TO planner_fixture_service',
      );
    }
    for (const name of [
      'planner_interviews',
      'planner_interview_engagements',
      'planner_interview_rounds',
      'planner_interview_questions',
      'planner_interview_options',
      'planner_interview_round_seals',
      'planner_interview_observations',
      'planner_interview_answers',
    ]) {
      await postgres.admin.query(
        'GRANT SELECT,INSERT ON ' + table(name) + ' TO planner_fixture_service',
      );
    }
    await postgres.admin.query(
      'GRANT SELECT ON ' + table('planner_interview_completions') + ' TO planner_fixture_service',
    );
    const url = new URL('postgresql://localhost/postgres');
    url.username = 'planner_fixture_service';
    url.password = password;
    url.searchParams.set('host', String(postgres.worker.options.host));
    url.searchParams.set('port', String(postgres.worker.options.port));
    // Wrong caller namespace must be reset by the checked factory.
    url.searchParams.set('options', '-c search_path=public');
    database = openTenantDatabase({
      connectionString: url.toString(),
      schema,
      maxConnections: 2,
    });
    const serviceDatabase = database;
    const store = createPlannerStore(serviceDatabase);
    let count = 0;
    let nextComment = 10000;

    async function seedBinding(
      options: {
        app?: 'planner' | 'review';
        tenantId?: string;
        githubInstallationId?: number;
        shareRepositoryWith?: PlannerFixtureBinding;
      } = {},
    ): Promise<PlannerFixtureBinding> {
      count++;
      const shared = options.shareRepositoryWith;
      const tenantId = shared?.tenantId ?? options.tenantId ?? randomUUID();
      const organizationId = shared?.organizationId ?? randomUUID();
      const installationId = randomUUID();
      const repositoryId = shared?.repositoryId ?? randomUUID();
      const app = options.app ?? 'planner';
      const githubAppId = app === 'planner' ? 42 : 41;
      const githubInstallationId = options.githubInstallationId ?? 3000 + count;
      const githubRepositoryId = shared?.githubRepositoryId ?? 2000 + count;
      const owner = shared?.owner ?? 'planner-fixture-' + count;
      const repo = shared?.repo ?? 'repository';
      if (!shared) {
        await postgres.admin.query(
          'INSERT INTO ' +
            table('tenants') +
            "(id,slug,name) VALUES($1,$2,'Planner fixture') ON CONFLICT(id) DO NOTHING",
          [tenantId, 'planner-fixture-' + count],
        );
        await postgres.admin.query(
          'INSERT INTO ' +
            table('organizations') +
            '(id,tenant_id,github_org_id,login) VALUES($1,$2,$3,$4)',
          [organizationId, tenantId, 1000 + count, owner],
        );
      }
      await postgres.admin.query(
        'INSERT INTO ' +
          table('installations') +
          '(id,tenant_id,organization_id,github_installation_id,app_slug,app_namespace,github_app_id)' +
          ' VALUES($1,$2,$3,$4,$5,$6,$7)',
        [
          installationId,
          tenantId,
          organizationId,
          githubInstallationId,
          'fixture-' + app,
          app,
          githubAppId,
        ],
      );
      if (!shared) {
        await postgres.admin.query(
          'INSERT INTO ' +
            table('repositories') +
            '(id,tenant_id,organization_id,installation_id,github_repo_id,full_name)' +
            ' VALUES($1,$2,$3,$4,$5,$6)',
          [
            repositoryId,
            tenantId,
            organizationId,
            installationId,
            githubRepositoryId,
            owner + '/' + repo,
          ],
        );
      }
      await postgres.admin.query(
        'INSERT INTO ' +
          table('repository_installation_bindings') +
          '(tenant_id,repository_id,installation_id,organization_id,app_namespace,github_app_id)' +
          ' VALUES($1,$2,$3,$4,$5,$6)',
        [tenantId, repositoryId, installationId, organizationId, app, githubAppId],
      );
      return {
        tenantId,
        organizationId,
        repositoryId,
        installationId,
        githubAppId,
        githubInstallationId,
        githubRepositoryId,
        owner,
        repo,
        app,
      };
    }

    async function seedDelivery(options: {
      binding: PlannerFixtureBinding;
      body: string;
      commentId?: number;
      senderId?: number;
      authorId?: number;
      userType?: 'User' | 'Bot';
      senderType?: 'User' | 'Bot';
      issueNumber?: number;
      queued?: boolean;
      action?: 'created' | 'edited';
      rawSha256?: string;
      rawTransform?: (payload: Record<string, unknown>) => Record<string, unknown>;
      projectionTransform?: (payload: Record<string, unknown>) => Record<string, unknown>;
      eventHeader?: string;
      contentType?: string;
      updatedAt?: string;
    }) {
      const binding = options.binding;
      const issueNumber = options.issueNumber ?? 7;
      const commentId = options.commentId ?? ++nextComment;
      const senderId = options.senderId ?? 123;
      const authorId = options.authorId ?? senderId;
      const userType = options.userType ?? 'User';
      const senderType = options.senderType ?? userType;
      const payload = {
        action: options.action ?? 'created',
        installation: { id: binding.githubInstallationId },
        repository: {
          id: binding.githubRepositoryId,
          full_name: binding.owner + '/' + binding.repo,
        },
        issue: { id: 5000 + issueNumber, number: issueNumber },
        comment: {
          id: commentId,
          body: options.body,
          ...(options.updatedAt ? { updated_at: options.updatedAt } : {}),
          user: { id: authorId, login: 'fixture-author', type: userType },
        },
        sender: { id: senderId, login: 'fixture-author', type: senderType },
      };
      const rawBody = Buffer.from(
        JSON.stringify(
          options.rawTransform ? options.rawTransform(structuredClone(payload)) : payload,
        ),
      );
      const projection = options.projectionTransform
        ? options.projectionTransform(structuredClone(payload))
        : payload;
      const guid = randomUUID();
      const saved = await postgres.admin.query<{ id: string }>(
        'INSERT INTO ' +
          table('webhook_deliveries') +
          '(tenant_id,app_slug,delivery_id,event,action,payload,signature_valid,installation_id,' +
          'github_app_id,raw_body,raw_sha256,retained_headers,key_generation)' +
          " VALUES($1,$2,$3,'issue_comment',$4,$5,true,$6,$7,$8,$9,$10,'current') RETURNING id",
        [
          binding.tenantId,
          binding.app,
          guid,
          payload.action,
          projection,
          binding.installationId,
          binding.githubAppId,
          rawBody,
          options.rawSha256 ?? plannerHash(rawBody),
          {
            'content-type': options.contentType ?? 'application/json',
            'x-github-delivery': guid,
            'x-github-event': options.eventHeader ?? 'issue_comment',
          },
        ],
      );
      const queued = options.queued !== false;
      const outbox = await postgres.admin.query<{ id: string }>(
        'INSERT INTO ' +
          table('webhook_outbox') +
          '(tenant_id,delivery_id,installation_id,app_namespace,state,queued_at)' +
          " VALUES($1,$2,$3,$4,$5,CASE WHEN $5='queued' THEN now() ELSE NULL END) RETURNING id",
        [
          binding.tenantId,
          saved.rows[0]!.id,
          binding.installationId,
          binding.app,
          queued ? 'queued' : 'pending',
        ],
      );
      return {
        tenantId: binding.tenantId,
        referenceId: outbox.rows[0]!.id,
        deliveryId: saved.rows[0]!.id,
        binding,
        issueNumber,
        commentId,
        senderId,
        authorId,
        body: options.body,
      };
    }

    const previewInput = (
      binding: PlannerFixtureBinding,
      issueNumber = 7,
      documentJson = JSON.stringify({ summary: 'Unverified fixture preview', items: [] }),
    ) => ({
      tenantId: binding.tenantId,
      repositoryId: binding.repositoryId,
      issueNumber,
      documentJson,
      contentHash: plannerHash(documentJson),
    });
    const decision = (
      delivery: Awaited<ReturnType<typeof seedDelivery>>,
      draft: PlannerDraft,
      overrides: Partial<PlannerDecisionInput> = {},
    ): Omit<PlannerDecisionInput, 'observationFence'> => ({
      tenantId: delivery.tenantId,
      referenceId: delivery.referenceId,
      commentId: delivery.commentId,
      actorId: delivery.senderId,
      actorLogin: 'fixture-author',
      command: 'approve_dry_run',
      commandHash: plannerHash(
        JSON.stringify({
          command: 'approve_dry_run',
          version: draft.version,
          contentHash: draft.contentHash,
        }),
      ),
      expectedVersion: draft.version,
      expectedHash: draft.contentHash,
      permission: 'write',
      permissionSource: 'github_live',
      permissionCheckedAt: new Date().toISOString(),
      liveCommentHash: plannerHash(delivery.body),
      liveActorId: delivery.authorId,
      replyBodies,
      ...overrides,
    });
    async function recordDecision(input: Omit<PlannerDecisionInput, 'observationFence'>) {
      const delivery = await store.loadDelivery({
        tenantId: input.tenantId,
        referenceId: input.referenceId,
      });
      if (!delivery?.observationFence) throw new Error('Planner fixture observation unavailable');
      return store.recordDecision({ ...input, observationFence: delivery.observationFence });
    }
    return {
      postgres,
      schema,
      table,
      database: serviceDatabase,
      store,
      recordDecision,
      serviceConnectionString: url.toString(),
      seedBinding,
      seedDelivery,
      previewInput,
      decision,
      async close() {
        await serviceDatabase.close();
        await postgres.close();
      },
    };
  } catch (error) {
    await database?.close();
    await postgres.close();
    throw error;
  }
}
