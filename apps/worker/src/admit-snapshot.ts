import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertFileAnalysisFixtureDatabase,
  assertLocalFixtureDatabase,
  DEVELOPER_FIXTURE_TENANT_ID,
  openChangeAreaStore,
  openCommitSnapshotStore,
  openTenantDatabase,
  type AdmittedCaptureReader,
  type SnapshotAdmissionBinding,
  type SnapshotAdmissionReceipt,
  type TenantDatabase,
} from '@ctr/db';
import { createAdmissionCaptureClient, type AdmissionCaptureClient } from '@ctr/github-app';
import { prepareReview } from './activities.js';
import {
  createAdmittedFileAnalysis,
  type FileAnalysisPolicy,
  type AdmittedRoutingFacts,
} from './admitted-file-analysis.js';
import {
  createMockReviewExecutor,
  readMockWorkerConfiguration,
  type MockWorkerConfiguration,
} from './mock-execution.js';
import type { ReviewWorkflowResult } from './types.js';
import { resolveWorkerDatabaseReferences } from './database-references.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const SCHEMA = /^[a-z_][a-z0-9_]{0,62}$/;

export interface SnapshotAdmissionConfiguration {
  readonly tenantId: string;
  readonly connectionString: string;
  readonly schema: string;
}
export interface SnapshotAdmissionInput {
  readonly app: 'review' | 'planner';
  readonly repositoryId: string;
  readonly pullNumber: number;
  readonly expectedHeadSha: string;
}
export class SnapshotAdmissionRuntimeError extends Error {
  constructor(
    readonly reason:
      'configuration' | 'input' | 'cancelled' | 'admission_failed' | 'execution_failed',
  ) {
    super(`Snapshot admission ${reason}`);
    this.name = 'SnapshotAdmissionRuntimeError';
  }
}

/** Explicit operator configuration. Migration credentials and ambient tenant claims are ignored. */
export function readSnapshotAdmissionConfiguration(
  environment: NodeJS.ProcessEnv,
): SnapshotAdmissionConfiguration {
  const tenantId = environment['CTR_SNAPSHOT_TENANT_ID'];
  const connectionString = environment['CTR_SNAPSHOT_TENANT_DATABASE_URL'];
  const schema = environment['CTR_SNAPSHOT_DATABASE_SCHEMA'] ?? 'public';
  if (!tenantId || !UUID.test(tenantId) || !connectionString || !SCHEMA.test(schema))
    throw new SnapshotAdmissionRuntimeError('configuration');
  if (
    tenantId === DEVELOPER_FIXTURE_TENANT_ID &&
    environment['BILLING_MODE'] !== undefined &&
    environment['BILLING_MODE'] !== '' &&
    environment['BILLING_MODE'] !== 'disabled'
  )
    throw new SnapshotAdmissionRuntimeError('configuration');
  try {
    if (tenantId === DEVELOPER_FIXTURE_TENANT_ID)
      assertLocalFixtureDatabase(connectionString, environment);
    const url = new URL(connectionString);
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.hostname) throw 0;
  } catch {
    throw new SnapshotAdmissionRuntimeError('configuration');
  }
  return Object.freeze({ tenantId, connectionString, schema });
}

function input(value: SnapshotAdmissionInput): SnapshotAdmissionInput {
  const copy = { ...value };
  if (
    (copy.app !== 'review' && copy.app !== 'planner') ||
    typeof copy.repositoryId !== 'string' ||
    !UUID.test(copy.repositoryId) ||
    !Number.isSafeInteger(copy.pullNumber) ||
    copy.pullNumber < 1 ||
    typeof copy.expectedHeadSha !== 'string' ||
    !SHA.test(copy.expectedHeadSha)
  )
    throw new SnapshotAdmissionRuntimeError('input');
  return Object.freeze(copy);
}
function checkSignal(signal?: AbortSignal): void {
  if (signal?.aborted) throw new SnapshotAdmissionRuntimeError('cancelled');
}

type CaptureFactory = (binding: SnapshotAdmissionBinding) => AdmissionCaptureClient;

/** Source-only test seam; production callers use the fixed factory below. */
export function createSnapshotAdmissionServiceInternal(
  configuration: SnapshotAdmissionConfiguration,
  database: TenantDatabase,
  captureFactory: CaptureFactory,
  developerMock = false,
) {
  const tenantId = configuration.tenantId;
  const connectionString = configuration.connectionString;
  const schema = configuration.schema;
  if (!UUID.test(tenantId)) throw new SnapshotAdmissionRuntimeError('configuration');
  const store = openCommitSnapshotStore(database, { developerMock });
  const changeAreas = openChangeAreaStore(database);

  async function admit(value: SnapshotAdmissionInput, signal?: AbortSignal) {
    const request = input(value);
    checkSignal(signal);
    try {
      const receipt = await store.admit(
        { ...request, tenantId, ...(signal ? { signal } : {}) },
        async (binding, acquisitionSignal) => {
          const client = captureFactory(binding);
          try {
            return await client.capture(
              { pullNumber: request.pullNumber, expectedHeadSha: request.expectedHeadSha },
              acquisitionSignal,
            );
          } finally {
            client.close();
          }
        },
      );
      checkSignal(signal);
      // Admission and classification commit separately. Never hand off the run
      // until its own persisted snapshot has a valid immutable classification;
      // retrying admission recovers the same run and records it idempotently.
      await changeAreas.record({
        tenantId,
        runId: receipt.runId,
        expectedHeadSha: request.expectedHeadSha,
        ...(signal ? { signal } : {}),
      });
      checkSignal(signal);
      return receipt;
    } catch {
      checkSignal(signal);
      throw new SnapshotAdmissionRuntimeError('admission_failed');
    }
  }

  return Object.freeze({
    admit,
    /** Trusted operator boundary. Policy, Git objects, reader and routing facts
     * are server capabilities and must never be populated from a PR request. */
    async admitAndPlanReview(
      value: SnapshotAdmissionInput,
      options: {
        reader: AdmittedCaptureReader;
        objectDirectory: string;
        policy: FileAnalysisPolicy;
        facts: AdmittedRoutingFacts;
      },
      signal?: AbortSignal,
    ) {
      // ADR 0013 and #986 require an approved archive/hold/purge path before
      // these immutable path records may be used for a customer repository.
      try {
        assertFileAnalysisFixtureDatabase(database, { connectionString, schema });
      } catch {
        throw new SnapshotAdmissionRuntimeError('configuration');
      }
      const request = input(value);
      if (request.app !== 'review') throw new SnapshotAdmissionRuntimeError('input');
      const { reader, objectDirectory } = options;
      const { policy, facts } = structuredClone({ policy: options.policy, facts: options.facts });
      const admission = await admit(request, signal);
      checkSignal(signal);
      try {
        const analyzer = createAdmittedFileAnalysis(database, reader, objectDirectory);
        const { analysis, floor } = await analyzer.route(
          { tenantId, runId: admission.runId, expectedHeadSha: admission.headSha },
          policy,
          facts,
          signal,
        );
        checkSignal(signal);
        if (analysis.snapshotHash !== admission.contentHash) throw new Error('Snapshot mismatch');
        // An optional exclusion never narrows the work of a required agent.
        return {
          admission,
          analysis,
          floor,
          required: floor.mandatoryAgents.map((agent) => ({
            agent,
            snapshotId: admission.snapshotId,
            headSha: admission.headSha,
            paths: analysis.selection.routingPaths,
          })),
          optionalPaths: analysis.selection.optionalPaths,
        };
      } catch {
        checkSignal(signal);
        throw new SnapshotAdmissionRuntimeError('admission_failed');
      }
    },
    async admitAndExecuteMock(
      value: SnapshotAdmissionInput,
      mockConfiguration: MockWorkerConfiguration,
      mockDatabase: TenantDatabase,
      signal?: AbortSignal,
    ): Promise<{ admission: SnapshotAdmissionReceipt; execution: ReviewWorkflowResult }> {
      if (
        mockConfiguration.tenantId !== tenantId ||
        mockConfiguration.connectionString !== connectionString ||
        mockConfiguration.schema !== schema
      )
        throw new SnapshotAdmissionRuntimeError('configuration');
      // Copy the trusted execution configuration before acquisition yields.
      const mock = Object.freeze({
        ...mockConfiguration,
        execution: Object.freeze({ ...mockConfiguration.execution }),
      });
      const executor = createMockReviewExecutor(mock, mockDatabase);
      const admission = await admit(value, signal);
      checkSignal(signal);
      try {
        const prepared = await prepareReview({
          tenantId,
          persistedRunId: admission.runId,
          repository: admission.repository,
          pullRequestNumber: admission.pullNumber,
          headSha: admission.headSha,
        });
        checkSignal(signal);
        const execution = await executor.execute(prepared, signal);
        checkSignal(signal);
        return { admission, execution };
      } catch {
        checkSignal(signal);
        throw new SnapshotAdmissionRuntimeError('execution_failed');
      }
    },
  });
}

/** The fixed tenant and checked pool belong to a trusted server/operator, never a request body. */
export function createSnapshotAdmissionService(
  configuration: SnapshotAdmissionConfiguration,
  database: TenantDatabase,
  developerMock = false,
) {
  const { admit, admitAndExecuteMock } = createSnapshotAdmissionServiceInternal(
    configuration,
    database,
    createAdmissionCaptureClient,
    developerMock,
  );
  // Explicitly keep the fixture-only planning operation off the runtime API.
  return Object.freeze({ admit, admitAndExecuteMock });
}

function outputAdmission(receipt: SnapshotAdmissionReceipt) {
  return {
    tenantId: receipt.tenantId,
    runId: receipt.runId,
    snapshotId: receipt.snapshotId,
    headSha: receipt.headSha,
    contentHash: receipt.contentHash,
    repository: receipt.repository,
    pullNumber: receipt.pullNumber,
    replayed: receipt.replayed,
  };
}
function outputExecution(result: ReviewWorkflowResult) {
  return {
    reviewId: result.reviewId,
    persistedRunId: result.persistedRunId,
    headSha: result.headSha,
    status: result.status,
    decision: result.decision,
    evidenceDigest: result.evidenceDigest,
    replayed: result.replayed,
  };
}

/** Actual privileged command: admission commits before optional offline mock execution begins. */
export async function runSnapshotAdmission(
  args: readonly string[],
  environment: NodeJS.ProcessEnv = process.env,
  signal?: AbortSignal,
): Promise<void> {
  if (args.length === 1 && args[0] === '--help') {
    process.stdout.write(
      'Usage: admit:snapshot <review|planner> <repository-uuid> <pr-number> <head-sha> <admit|execute-mock>\n',
    );
    return;
  }
  const requestedAction = args[4];
  const resolved = await resolveWorkerDatabaseReferences(
    environment,
    requestedAction === 'execute-mock'
      ? ['CTR_SNAPSHOT_TENANT_DATABASE_URL', 'CTR_MOCK_TENANT_DATABASE_URL']
      : ['CTR_SNAPSHOT_TENANT_DATABASE_URL'],
  );
  const configuration = readSnapshotAdmissionConfiguration(resolved);
  const [app, repositoryId, number, expectedHeadSha, action] = [...args];
  if (
    args.length !== 5 ||
    (app !== 'review' && app !== 'planner') ||
    !repositoryId ||
    !number ||
    !/^[1-9][0-9]*$/.test(number) ||
    !expectedHeadSha ||
    (action !== 'admit' && action !== 'execute-mock')
  )
    throw new SnapshotAdmissionRuntimeError('input');
  const request = input({ app, repositoryId, pullNumber: Number(number), expectedHeadSha });
  const mock = action === 'execute-mock' ? readMockWorkerConfiguration(resolved) : undefined;
  if (
    action === 'execute-mock' &&
    (!mock ||
      mock.tenantId !== configuration.tenantId ||
      mock.connectionString !== configuration.connectionString ||
      mock.schema !== configuration.schema)
  )
    throw new SnapshotAdmissionRuntimeError('configuration');
  checkSignal(signal);
  const database = openTenantDatabase({
    connectionString: configuration.connectionString,
    schema: configuration.schema,
    maxConnections: 1,
    transactionTimeoutMs: 60000,
  });
  let mockDatabase: TenantDatabase | undefined;
  let failure: { error: unknown } | undefined;
  let closeFailed = false;
  try {
    const service = createSnapshotAdmissionService(configuration, database);
    if (mock) {
      mockDatabase = openTenantDatabase({
        connectionString: mock.connectionString,
        schema: mock.schema,
        maxConnections: 1,
        transactionTimeoutMs: 30000,
      });
      const result = await service.admitAndExecuteMock(request, mock, mockDatabase, signal);
      process.stdout.write(
        `${JSON.stringify({
          admission: outputAdmission(result.admission),
          execution: outputExecution(result.execution),
        })}\n`,
      );
      if (result.execution.status !== 'completed' || result.execution.decision !== 'non_blocking')
        process.exitCode = 1;
    } else {
      const admission = await service.admit(request, signal);
      process.stdout.write(`${JSON.stringify({ admission: outputAdmission(admission) })}\n`);
    }
  } catch (error) {
    failure = { error };
  } finally {
    try {
      await mockDatabase?.close();
    } catch {
      closeFailed = true;
    }
    try {
      await database.close();
    } catch {
      closeFailed = true;
    }
  }
  if (failure)
    throw failure.error instanceof SnapshotAdmissionRuntimeError
      ? failure.error
      : new SnapshotAdmissionRuntimeError('admission_failed');
  if (closeFailed) throw new SnapshotAdmissionRuntimeError('admission_failed');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const controller = new AbortController();
  const interrupted = () => controller.abort();
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  try {
    await runSnapshotAdmission(process.argv.slice(2), process.env, controller.signal);
  } catch {
    process.stderr.write(
      'Snapshot admission or requested mock execution did not complete; retry against the trusted repository and expected head\n',
    );
    process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', interrupted);
    process.removeListener('SIGTERM', interrupted);
  }
}
