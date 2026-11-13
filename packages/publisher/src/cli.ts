#!/usr/bin/env node
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCheckPublicationStore, openTenantDatabase } from '@ctr/db';
import { openCheckClient } from '@ctr/github-app';
import { createCheckDispatcher } from './dispatch.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HELP = `Usage: ctr-publish-check <dispatch|abandon> <tenant-uuid> <persisted-run-uuid>
Privileged operator command. dispatch publishes or safely reconciles a persisted Review App check.
abandon stops future reconciliation and records cancellation; an uncertain remote check may already exist.
Required: PUBLISHER_TENANT_DATABASE_URL, PUBLISHER_DATABASE_SCHEMA, PUBLISHER_DASHBOARD_URL,
CTR_REVIEW_APP_CLIENT_ID and CTR_REVIEW_APP_PRIVATE_KEY_PATH.
The database login must pass checked tenant-role validation. No DATABASE_URL fallback exists.
Only state=published exits zero; other dispositions exit two. Failures print no credentials or payloads.
`;

/** The operator owns all arguments and environment; do not expose this as an unauthenticated API. */
export async function runPublisherCli(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<void> {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(HELP);
    return;
  }
  const [command, tenantId, runId] = args;
  if (
    args.length !== 3 ||
    !['dispatch', 'abandon'].includes(command ?? '') ||
    !tenantId ||
    !runId ||
    !UUID.test(tenantId) ||
    !UUID.test(runId)
  )
    throw new Error('configuration');
  const connectionString = env['PUBLISHER_TENANT_DATABASE_URL'];
  const schema = env['PUBLISHER_DATABASE_SCHEMA'];
  const origin = env['PUBLISHER_DASHBOARD_URL'];
  if (!connectionString || !schema || !origin) throw new Error('configuration');
  const base = new URL(origin);
  if (
    base.protocol !== 'https:' ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !base.pathname.endsWith('/')
  )
    throw new Error('configuration');
  const detailsUrl = new URL(`runs/${runId}`, base).href;
  const database = openTenantDatabase({ connectionString, schema, maxConnections: 2 });
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  try {
    const store = createCheckPublicationStore(database);
    const options = { tenantId, runId, detailsUrl, signal: controller.signal };
    if (command === 'dispatch') {
      const result = await createCheckDispatcher(store, (binding) =>
        openCheckClient(binding, { env }),
      )(options);
      if (controller.signal.aborted) throw new Error('cancelled');
      process.stdout.write(`${JSON.stringify(result)}\n`);
      if (result.state !== 'published') process.exitCode = 2;
    } else {
      const intent = await store.prepare(options);
      if (intent.phase === 'published') {
        process.stdout.write(
          `${JSON.stringify({ publicationId: intent.publicationId, state: 'published', remoteId: intent.remoteId })}\n`,
        );
      } else {
        const claim = await store.claim({
          tenantId,
          publicationId: intent.publicationId,
          signal: controller.signal,
        });
        if (claim) await store.finish(claim, { kind: 'cancelled' }, controller.signal);
        controller.signal.throwIfAborted();
        process.stdout.write(
          `${JSON.stringify({ publicationId: intent.publicationId, state: claim ? 'cancelled' : intent.phase, remoteMayExist: true })}\n`,
        );
        process.exitCode = 2;
      }
    }
  } finally {
    await database.close();
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    if (controller.signal.aborted) process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runPublisherCli(process.argv.slice(2), process.env);
  } catch {
    process.stderr.write(
      'Check publication failed; inspect durable state with trusted credentials.\n',
    );
    process.exitCode = 1;
  }
}
