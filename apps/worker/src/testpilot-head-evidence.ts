import {
  buildTestpilotLineMap,
  TestpilotBindingMismatchError,
  type ChangedFile,
  type TestCoverageReport,
} from '@ctr/evidence';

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
type Inventory = Readonly<{
  installationId: number;
  repositoryId: number;
  headSha: string;
  runs: readonly CheckRun[];
}>;
type CoverageSource = Readonly<{
  binding: TestpilotBinding;
  reports: readonly TestCoverageReport[];
}>;
export interface TestpilotSources {
  readonly checks: (head: string) => Promise<Inventory>;
  readonly coverage: () => Promise<CoverageSource>;
}
type Unavailable = {
  status: 'unavailable';
  reason: 'source_unavailable' | 'binding_mismatch' | 'invalid_data';
};
type Range = {
  start: number;
  end: number;
  kind: 'covered' | 'unknown' | 'not_instrumented';
  testIds: readonly string[];
};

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
            typeof run.name !== 'string' ||
            run.name.length < 1 ||
            run.name.length > 255 ||
            typeof run.status !== 'string' ||
            !CHECK_STATUSES.has(run.status as CheckRun['status']) ||
            !(
              run.conclusion === null ||
              (typeof run.conclusion === 'string' &&
                run.conclusion.length >= 1 &&
                run.conclusion.length <= 63)
            ) ||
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
        const sourceBinding = source.binding;
        if (
          sourceBinding.installationId !== binding.installationId ||
          sourceBinding.repositoryId !== binding.repositoryId ||
          sourceBinding.repository !== binding.repository ||
          sourceBinding.head !== binding.head
        )
          return { status: 'unavailable', reason: 'binding_mismatch' } as const;
        else {
          const map = buildTestpilotLineMap(binding, changes, source.reports);
          const files = map.files.map((file) => {
            const events: {
              at: number;
              change?: number;
              covered?: readonly string[] | null;
              uninstrumented?: number;
            }[] = [];
            for (const change of changes.filter((item) => item.path === file.path))
              for (const range of change.lines)
                events.push({ at: range.start, change: 1 }, { at: range.end + 1, change: -1 });
            for (const range of file.covered)
              events.push(
                { at: range.start, covered: range.testIds },
                { at: range.end + 1, covered: null },
              );
            for (const report of file.reports) {
              if (!report.reported) continue;
              for (const range of report.notInstrumented)
                events.push(
                  { at: range.start, uninstrumented: 1 },
                  { at: range.end + 1, uninstrumented: -1 },
                );
            }
            events.sort((a, b) => a.at - b.at);
            const ranges: Range[] = [];
            let activeChanges = 0,
              uninstrumented = 0,
              covered: readonly string[] = [],
              previous = 0,
              i = 0;
            while (i < events.length) {
              const at = events[i]!.at;
              if (activeChanges > 0 && at > previous) {
                const kind = covered.length
                  ? 'covered'
                  : file.reports.length > 0 && uninstrumented === file.reports.length
                    ? 'not_instrumented'
                    : 'unknown';
                const ids = kind === 'covered' ? covered : [];
                const last = ranges.at(-1);
                if (
                  last &&
                  last.end + 1 === previous &&
                  last.kind === kind &&
                  last.testIds.length === ids.length &&
                  last.testIds.every((id, index) => id === ids[index])
                )
                  last.end = at - 1;
                else ranges.push({ start: previous, end: at - 1, kind, testIds: ids });
              }
              while (i < events.length && events[i]!.at === at) {
                const event = events[i++]!;
                activeChanges += event.change ?? 0;
                uninstrumented += event.uninstrumented ?? 0;
                if (event.covered !== undefined) covered = event.covered ?? [];
              }
              previous = at;
            }
            return { path: file.path, ranges };
          });
          return { status: 'available', summary: map.summary, files } as const;
        }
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
