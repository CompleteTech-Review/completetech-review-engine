import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reviewRunProcessingKey } from '../src/processing-keys.js';

const tenantId = '00000000-0000-4000-8000-000000000001';
const pullRequestId = '00000000-0000-4000-8000-000000000002';
const commitSnapshotId = '00000000-0000-4000-8000-000000000003';
const headSha = 'a'.repeat(40);

interface CatalogEntry {
  readonly kind: string;
  readonly name: string;
  readonly definition: unknown;
}

// The committed baseline is what CI's "Database migrations" job proves the migrations
// produce on PostgreSQL 16, so these assertions describe the real schema.
const catalog = (
  JSON.parse(
    readFileSync(new URL('./fixtures/migration-catalog-pg16.json', import.meta.url), 'utf8'),
  ) as { catalog: CatalogEntry[] }
).catalog;

function definition(kind: string, name: string): string {
  const entry = catalog.find((item) => item.kind === kind && item.name === name);
  if (!entry) throw new Error(`missing catalog ${kind} ${name}`);
  return JSON.stringify(entry.definition);
}

describe('review run processing key', () => {
  it('composes tenant, pull request, snapshot and head SHA in the trigger order', () => {
    expect(reviewRunProcessingKey({ tenantId, pullRequestId, commitSnapshotId, headSha })).toBe(
      `db:review:${tenantId}:${pullRequestId}:${commitSnapshotId}:${headSha}`,
    );
  });

  it('separates different head SHAs and snapshots of the same pull request', () => {
    const base = reviewRunProcessingKey({ tenantId, pullRequestId, commitSnapshotId, headSha });
    expect(
      reviewRunProcessingKey({
        tenantId,
        pullRequestId,
        commitSnapshotId,
        headSha: 'b'.repeat(40),
      }),
    ).not.toBe(base);
    expect(
      reviewRunProcessingKey({
        tenantId,
        pullRequestId,
        commitSnapshotId: '00000000-0000-4000-8000-000000000004',
        headSha,
      }),
    ).not.toBe(base);
  });

  it.each([
    [{ tenantId: 'tenant' }, 'tenantId'],
    [{ tenantId: 'ABCDEF00-0000-4000-8000-000000000001' }, 'tenantId'],
    [{ pullRequestId: '' }, 'pullRequestId'],
    [{ commitSnapshotId: `${commitSnapshotId}:x` }, 'commitSnapshotId'],
    [{ headSha: 'main' }, 'headSha'],
    [{ headSha: 'A'.repeat(40) }, 'headSha'],
    [{ headSha: 'a'.repeat(64) }, 'headSha'],
    [{ headSha: undefined }, 'headSha'],
  ])('rejects a malformed component %j', (change, field) => {
    expect(() =>
      reviewRunProcessingKey({
        tenantId,
        pullRequestId,
        commitSnapshotId,
        headSha,
        ...change,
      } as never),
    ).toThrow(new RegExp(`^${field} must be`));
  });

  it('matches the database-derived review_runs key so a retry collides', () => {
    const trigger = definition('function', 'assign_idempotency_key()');
    expect(trigger).toContain(
      "'db:review:' || NEW.tenant_id::text || ':' || NEW.pull_request_id::text || ':' ||\\n      NEW.commit_snapshot_id::text || ':' || NEW.head_sha;",
    );
    expect(definition('index', 'review_runs_tenant_key_idx')).toContain(
      'CREATE UNIQUE INDEX review_runs_tenant_key_idx ON <fixture_schema>.review_runs USING btree (tenant_id, idempotency_key)',
    );
  });

  it('binds the keyed snapshot to its capturing installation', () => {
    expect(
      definition('constraint', 'commit_snapshots.commit_snapshots_capture_installation_fk'),
    ).toContain(
      'FOREIGN KEY (capture_installation_id, tenant_id, capture_app_namespace, capture_github_app_id) REFERENCES installations(id, tenant_id, app_namespace, github_app_id)',
    );
  });
});

describe('webhook delivery deduplication', () => {
  it('accepts each X-GitHub-Delivery once per app, in either GUID spelling', () => {
    expect(
      definition('constraint', 'webhook_deliveries.webhook_deliveries_app_delivery_key'),
    ).toContain('UNIQUE (app_slug, delivery_id)');
    expect(definition('index', 'webhook_deliveries_app_guid_key')).toContain(
      'CREATE UNIQUE INDEX webhook_deliveries_app_guid_key ON <fixture_schema>.webhook_deliveries USING btree (app_slug, delivery_guid)',
    );
    expect(definition('constraint', 'webhook_outbox.webhook_outbox_delivery_id_key')).toContain(
      'UNIQUE (delivery_id)',
    );
  });

  it('binds each verified delivery to the installation that sent it', () => {
    expect(
      definition('constraint', 'webhook_deliveries.webhook_deliveries_installation_fk'),
    ).toContain(
      'FOREIGN KEY (installation_id, tenant_id, app_slug, github_app_id) REFERENCES installations(id, tenant_id, app_namespace, github_app_id)',
    );
  });
});

describe('planner session processing key', () => {
  it('keys a session per issue and freezes its installation binding', () => {
    expect(
      definition(
        'constraint',
        'planner_sessions.planner_sessions_tenant_id_repository_id_issue_number_key',
      ),
    ).toContain('UNIQUE (tenant_id, repository_id, issue_number)');
    expect(
      definition(
        'constraint',
        'planner_sessions.planner_sessions_installation_id_tenant_id_app_namespace_g_fkey',
      ),
    ).toContain(
      'FOREIGN KEY (installation_id, tenant_id, app_namespace, github_app_id) REFERENCES installations(id, tenant_id, app_namespace, github_app_id)',
    );
    const preserve = definition('function', 'preserve_planner_session()');
    expect(preserve).toContain('NEW.installation_id');
    expect(preserve).toContain('NEW.github_installation_id');
    expect(preserve).toContain('planner session identity and monotone draft version are immutable');
  });

  it('processes a planner command once per session, comment and command', () => {
    expect(
      definition(
        'constraint',
        'planner_attempts.planner_attempts_tenant_id_session_id_comment_id_command_ha_key',
      ),
    ).toContain('UNIQUE (tenant_id, session_id, comment_id, command_hash)');
  });
});
