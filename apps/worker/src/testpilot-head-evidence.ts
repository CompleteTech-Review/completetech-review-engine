import {
  buildTestpilotLineMap,
  TestpilotBindingMismatchError,
  type ChangedFile,
  type ExpectedTestShard,
  type TestCoverageReport,
  type TestCoverageShard,
} from '@ctr/evidence';
import {
  composeShardedTestpilotCoverage,
  projectTestpilotCoverageFiles,
  type ShardedCoverageSource,
  type TestpilotCoverageRange,
  type TestpilotCoverageUnavailable,
} from './testpilot-sharded-head.js';

export interface TestpilotBinding {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly repository: string;
  readonly head: string;
}
type CheckRun = Readonly<{
  id: number;
  appId: number;
  name: string;
  headSha: string;
  status: 'queued' | 'in_progress' | 'completed' | 'waiting' | 'requested' | 'pending';
  conclusion: string | null;
}>;
const MAX_CHECK_RUNS = 1000;
const CHECK_STATUSES = new Set<CheckRun['status']>([
  'queued',
  'in_progress',
  'completed',
  'waiting',
  'requested',
  'pending',
]);
const validCheckText = (value: unknown, max: number): value is string =>
  typeof value === 'string' &&
  value.length >= 1 &&
  Array.from(value).length <= max &&
  !value.includes('\0');
type Inventory = Readonly<{
  installationId: number;
  repositoryId: number;
  headSha: string;
  runs: readonly CheckRun[];
}>;
export type UnshardedCoverageSource = Readonly<{
  binding: TestpilotBinding;
  reports: readonly TestCoverageReport[];
}>;
export type TestpilotCoverageSource = UnshardedCoverageSource | ShardedCoverageSource;
export interface TestpilotSources {
  readonly checks: (head: string) => Promise<Inventory>;
  readonly coverage: () => Promise<TestpilotCoverageSource>;
}
type Unavailable = TestpilotCoverageUnavailable;
type Range = TestpilotCoverageRange;

/** Sources and admission are trusted; this function never authenticates or executes tests. */
export async function assembleTestpilotHeadEvidence(
  input: TestpilotBinding,
  changedFiles: readonly ChangedFile[],
  sources: TestpilotSources,
): Promise<{
  binding: TestpilotBinding;
  checks: { status: 'available'; runs: readonly CheckRun[] } | Unavailable;
  coverage:
    | {
        status: 'available';
        summary: { changedLines: number; coveredLines: number };
        files: readonly { path: string; ranges: readonly Range[] }[];
      }
    | Unavailable;
  evidenceLevel: 'model_inferred';
}> {
  const binding = {
    installationId: input.installationId,
    repositoryId: input.repositoryId,
    repository: input.repository,
    head: input.head,
  };
  if (
    !Number.isSafeInteger(binding.installationId) ||
    binding.installationId < 1 ||
    !Number.isSafeInteger(binding.repositoryId) ||
    binding.repositoryId < 1
  )
    throw new Error('invalid binding');
  // Validate and snapshot the changes before any source is called.
  const changes = changedFiles.map((file) => ({
    path: file.path,
    lines: file.lines.map((range) => ({ start: range.start, end: range.end })),
  }));
  buildTestpilotLineMap(binding, changes, []);
  const checksPromise = Promise.resolve()
    .then(() => sources.checks(binding.head))
    .then((inventory) => {
      try {
        if (!inventory || typeof inventory !== 'object')
          return { status: 'unavailable', reason: 'invalid_data' } as const;
        const installationId = inventory.installationId;
        const repositoryId = inventory.repositoryId;
        const headSha = inventory.headSha;
        if (
          installationId !== binding.installationId ||
          repositoryId !== binding.repositoryId ||
          headSha !== binding.head
        )
          return { status: 'unavailable', reason: 'binding_mismatch' } as const;
        const sourceRuns = inventory.runs;
        if (!Array.isArray(sourceRuns) || sourceRuns.length > MAX_CHECK_RUNS)
          return { status: 'unavailable', reason: 'invalid_data' } as const;
        const runs: CheckRun[] = [];
        const ids = new Set<number>();
        for (const item of sourceRuns as readonly unknown[]) {
          if (!item || typeof item !== 'object' || Array.isArray(item))
            return { status: 'unavailable', reason: 'invalid_data' } as const;
          const sourceRun = item as Record<string, unknown>;
          const run = {
            id: sourceRun.id,
            appId: sourceRun.appId,
            name: sourceRun.name,
            headSha: sourceRun.headSha,
            status: sourceRun.status,
            conclusion: sourceRun.conclusion,
          };
          if (run.headSha !== binding.head)
            return { status: 'unavailable', reason: 'binding_mismatch' } as const;
          if (
            !Number.isSafeInteger(run.id) ||
            (run.id as number) < 1 ||
            ids.has(run.id as number) ||
            !Number.isSafeInteger(run.appId) ||
            (run.appId as number) < 1 ||
            !validCheckText(run.name, 255) ||
            typeof run.status !== 'string' ||
            !CHECK_STATUSES.has(run.status as CheckRun['status']) ||
            !(run.conclusion === null || validCheckText(run.conclusion, 63)) ||
            (run.status === 'completed') !== (run.conclusion !== null)
          )
            return { status: 'unavailable', reason: 'invalid_data' } as const;
          ids.add(run.id as number);
          runs.push({
            id: run.id as number,
            appId: run.appId as number,
            name: run.name,
            headSha: run.headSha as string,
            status: run.status as CheckRun['status'],
            conclusion: run.conclusion as string | null,
          });
        }
        return { status: 'available', runs } as const;
      } catch {
        return { status: 'unavailable', reason: 'invalid_data' } as const;
      }
    })
    .catch(() => ({ status: 'unavailable', reason: 'source_unavailable' }) as const);
  const coveragePromise = Promise.resolve()
    .then(() => sources.coverage())
    .then((source) => {
      try {
        if (!source || typeof source !== 'object' || Array.isArray(source))
          return { status: 'unavailable', reason: 'invalid_data' } as const;
        const sourceRecord = source as Record<string, unknown>;
        const sourceBinding = sourceRecord.binding as TestpilotBinding | undefined;
        if (
          !sourceBinding ||
          typeof sourceBinding !== 'object' ||
          sourceBinding.installationId !== binding.installationId ||
          sourceBinding.repositoryId !== binding.repositoryId ||
          sourceBinding.repository !== binding.repository ||
          sourceBinding.head !== binding.head
        )
          return { status: 'unavailable', reason: 'binding_mismatch' } as const;
        const hasReports = Object.hasOwn(sourceRecord, 'reports');
        const hasExpected = Object.hasOwn(sourceRecord, 'expected');
        const hasShards = Object.hasOwn(sourceRecord, 'shards');
        if (hasReports && (hasExpected || hasShards))
          return { status: 'unavailable', reason: 'invalid_data' } as const;
        if (hasExpected || hasShards) {
          if (!hasExpected || !hasShards)
            return { status: 'unavailable', reason: 'invalid_data' } as const;
          const expected = sourceRecord.expected as readonly ExpectedTestShard[];
          const shards = sourceRecord.shards as readonly TestCoverageShard[];
          return composeShardedTestpilotCoverage(binding, changes, expected, shards);
        }
        if (!hasReports) return { status: 'unavailable', reason: 'invalid_data' } as const;
        const reports = sourceRecord.reports as readonly TestCoverageReport[];
        const map = buildTestpilotLineMap(binding, changes, reports);
        const files = projectTestpilotCoverageFiles(
          changes,
          map.files.map((file) => ({
            path: file.path,
            covered: file.covered,
            entries: file.reports,
          })),
        );
        return { status: 'available', summary: map.summary, files } as const;
      } catch (error) {
        return {
          status: 'unavailable',
          reason:
            error instanceof TestpilotBindingMismatchError ? 'binding_mismatch' : 'invalid_data',
        } as const;
      }
    })
    .catch(() => ({ status: 'unavailable', reason: 'source_unavailable' }) as const);
  const [checks, coverage] = await Promise.all([checksPromise, coveragePromise]);
  return { binding, checks, coverage, evidenceLevel: 'model_inferred' };
}
