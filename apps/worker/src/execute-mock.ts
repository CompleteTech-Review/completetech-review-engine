import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createMockAgentBinding,
  openMockAgentCatalog,
  openReplayAdmittedCaptureReader,
  openTenantDatabase,
} from '@ctr/db';
import type { KeyService } from '@ctr/evidence';
import type { BaseConfigClient } from '@ctr/github-app';
import { createReviewInstructions } from './review-instructions.js';
import { createLocalSharedContext } from './shared-context.js';
import { prepareReview } from './activities.js';
import { createMockReviewExecutor, readMockWorkerConfiguration } from './mock-execution.js';
import { readMockObservationConfiguration } from './mock-observation-config.js';
import { resolveWorkerDatabaseReferences } from './database-references.js';

/** Privileged operator entrypoint. Public requests cannot set its environment or arguments. */
export async function runPersistedMockReview(
  args: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
  sharedContext?: { readonly keys: KeyService; readonly expiresAt: string },
  instructionProfile?: { readonly baseConfigClient: Pick<BaseConfigClient, 'read'> },
): Promise<void> {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(
      'Usage: execute:mock <run-uuid> <head-sha> <repository> <pr-number> --mock\n',
    );
    return;
  }
  const resolved = await resolveWorkerDatabaseReferences(environment, [
    'CTR_MOCK_TENANT_DATABASE_URL',
  ]);
  const configuration = readMockWorkerConfiguration(resolved);
  const observation = readMockObservationConfiguration(resolved);
  if (!configuration || args.length !== 5) {
    throw new Error(
      'Explicit mock configuration and run UUID, expected head, repository, PR number are required',
    );
  }
  const [runId, headSha, repository, prNumber, confirmation] = args;
  if (
    !runId ||
    !headSha ||
    !/^[0-9a-f]{40}$/.test(headSha) ||
    !repository ||
    !prNumber ||
    !/^[1-9][0-9]*$/.test(prNumber) ||
    !Number.isSafeInteger(Number(prNumber)) ||
    confirmation !== '--mock'
  ) {
    throw new Error('Invalid persisted mock review arguments');
  }
  if (instructionProfile && (!sharedContext || observation)) {
    throw new Error('Invalid mock instruction profile');
  }
  const database = openTenantDatabase({
    connectionString: configuration.connectionString,
    schema: configuration.schema,
    transactionTimeoutMs: 30000,
  });
  let reader: Awaited<ReturnType<typeof openReplayAdmittedCaptureReader>> | undefined;
  let catalog: Awaited<ReturnType<typeof openMockAgentCatalog>> | undefined;
  try {
    if (observation)
      catalog = await openMockAgentCatalog({
        tenantConnectionString: configuration.connectionString,
        schema: configuration.schema,
        observer: observation.observer,
        ...(signal ? { signal } : {}),
      });
    const observed =
      catalog && observation ? createMockAgentBinding(catalog, observation.pin) : undefined;
    if (sharedContext)
      reader = await openReplayAdmittedCaptureReader({
        connectionString: configuration.connectionString,
        schema: configuration.schema,
      });
    const context =
      reader && sharedContext
        ? createLocalSharedContext(database, reader, sharedContext.keys, sharedContext.expiresAt)
        : undefined;
    const instructions =
      reader && instructionProfile
        ? createReviewInstructions(database, reader, instructionProfile.baseConfigClient)
        : undefined;
    const prepared = await prepareReview({
      tenantId: configuration.tenantId,
      repository,
      pullRequestNumber: Number(prNumber),
      headSha,
      persistedRunId: runId,
    });
    const result = await createMockReviewExecutor(
      configuration,
      database,
      context,
      observed,
      instructions,
    ).execute(prepared, signal);
    // Deliberately omit raw evidence, snapshot contents and database credentials.
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result.status !== 'completed' || result.decision !== 'non_blocking') process.exitCode = 1;
  } finally {
    try {
      await reader?.close();
    } finally {
      try {
        await catalog?.close();
      } finally {
        await database.close();
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const controller = new AbortController();
  const interrupted = (): void => controller.abort();
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    await runPersistedMockReview(process.argv.slice(2), process.env, controller.signal);
  } catch {
    process.stderr.write(
      'Persisted mock review did not complete; inspect the trusted run and database service\n',
    );
    process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', interrupted);
    process.removeListener('SIGTERM', interrupted);
  }
}
