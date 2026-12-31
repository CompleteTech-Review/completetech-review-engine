import { repositoryRelativePath } from './changed-lines.js';
import type { PipelinePackOutcome } from './pipeline-pack.js';
import {
  projectPipelineRunHistory,
  type PipelineRunHistoryProjection,
  type PipelineRunHistoryRecord,
  type PipelineRunHistoryStatus,
  type PipelineRunProjection,
  type PipelineRunScope,
} from './pipeline-run-history.js';
import { unsafeCharacters, type NormalizedSarif, type NormalizedSarifResult } from './sarif.js';

export const PIPELINE_WORKFLOW_TOOLS = ['actionlint', 'zizmor'] as const;
export type PipelineWorkflowToolId = (typeof PIPELINE_WORKFLOW_TOOLS)[number];

export type PipelineWorkflowSourceCoverageErrorReason =
  'invalid_input' | 'invalid_scope' | 'invalid_mapping' | 'conflicting_tool';

export class PipelineWorkflowSourceCoverageError extends Error {
  constructor(readonly reason: PipelineWorkflowSourceCoverageErrorReason) {
    super(`Pipeline workflow source coverage ${reason}`);
    this.name = 'PipelineWorkflowSourceCoverageError';
  }
}

/** Trusted mapping supplied by the caller between a GitHub Actions workflow ID and its path. */
export interface WorkflowPathMapping {
  readonly workflowId: string;
  readonly path: string;
}

/** Optional normalized SARIF and explicit scanned file coverage for a tool outcome. */
export interface PipelineStaticToolReport {
  readonly toolId: 'actionlint' | 'zizmor' | 'hadolint';
  readonly headSha?: string;
  readonly normalized?: NormalizedSarif;
  /** Explicit repository paths scanned by the tool, required for a successful empty report. */
  readonly coveredFiles?: readonly string[];
}

export interface PipelineWorkflowRunHistoryInput {
  readonly records: readonly PipelineRunHistoryRecord[];
  readonly truncated?: boolean;
}

export interface PipelineWorkflowSourceCoverageRequest {
  readonly scope: PipelineRunScope;
  /** Changed repository-relative file paths for the reviewed head. */
  readonly changedPaths: readonly string[];
  /** Trusted mapping of workflow IDs to repository paths. */
  readonly workflowMappings: readonly WorkflowPathMapping[];
  /** Output returned by `runPipelinePackReports`. */
  readonly packOutcomes: readonly PipelinePackOutcome[];
  /** Optional local normalized SARIF fixtures and explicit scanned file lists. */
  readonly staticReports?: readonly PipelineStaticToolReport[];
  /** Caller-authorized offline Actions run history records for the reviewed head. */
  readonly runHistory: PipelineWorkflowRunHistoryInput;
}

export type PipelineToolCoverageStatus =
  'covered' | 'unconfirmed' | 'failed' | 'missing' | 'wrong_head';

export interface PipelineWorkflowToolCoverage {
  readonly toolId: PipelineWorkflowToolId;
  readonly status: PipelineToolCoverageStatus;
  readonly reason?: string;
  readonly source: 'static_tool' | null;
  readonly evidenceLevel: 'static_tool' | null;
  readonly findingCount: number;
  readonly explicitFileCoverage: boolean;
}

export interface PipelineWorkflowHistorySummary {
  readonly status: PipelineRunHistoryStatus | 'unmapped' | 'ambiguous';
  readonly workflowId: string | null;
  readonly workflowIds: readonly string[];
  readonly hasObservedRuns: boolean;
  readonly runCount: number;
  readonly pendingRunCount: number;
  readonly completedRunCount: number;
  readonly runs: readonly PipelineRunProjection[];
}

export interface PipelineWorkflowFileCoverage {
  readonly path: string;
  readonly ownership: 'mapped' | 'unmapped' | 'ambiguous';
  readonly workflowId: string | null;
  readonly workflowIds: readonly string[];
  readonly staticAnalysis: {
    readonly actionlint: PipelineWorkflowToolCoverage;
    readonly zizmor: PipelineWorkflowToolCoverage;
    readonly status: 'covered' | 'partial' | 'missing';
  };
  readonly history: PipelineWorkflowHistorySummary;
  /**
   * True only when both actionlint and zizmor cover this workflow file and Actions
   * run history has observed runs for the reviewed head without truncation.
   */
  readonly hasStaticAndHistory: boolean;
  /** Never inferred from static analysis or Actions run history. */
  readonly testReproductionInferred: false;
}

export interface PipelineHadolintObservation {
  readonly path: string;
  readonly isDockerfile: boolean;
  readonly isChangedFile: boolean;
  readonly ruleId: string;
  readonly message: string;
  readonly severity: NormalizedSarifResult['severity'];
  readonly startLine: number;
  readonly endLine: number;
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
}

export interface PipelineHadolintSummary {
  readonly status: 'succeeded' | 'failed' | 'missing' | 'wrong_head';
  readonly reason?: string;
  readonly source: 'static_tool' | null;
  readonly evidenceLevel: 'static_tool' | null;
  readonly dockerfileObservations: readonly PipelineHadolintObservation[];
  readonly nonDockerfileObservations: readonly PipelineHadolintObservation[];
}

export interface PipelineWorkflowSourceCoverage {
  readonly scope: PipelineRunScope;
  readonly workflows: readonly PipelineWorkflowFileCoverage[];
  readonly hadolint: PipelineHadolintSummary;
  readonly historyProjection: PipelineRunHistoryProjection | null;
  readonly ignoredOtherHeadToolCount: number;
  readonly ignoredOtherHeadRunCount: number;
  readonly ignoredUnrelatedWorkflowRunCount: number;
  readonly testReproductionInferred: false;
}

const KNOWN_TOOL_IDS = new Set(['actionlint', 'zizmor', 'hadolint']);
const MAX_WORKFLOW_ID_LENGTH = 256;

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isValidHeadSha(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
}

function isValidWorkflowId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= MAX_WORKFLOW_ID_LENGTH &&
    !unsafeCharacters(value)
  );
}

function checkedRepoPath(
  value: unknown,
  reason: PipelineWorkflowSourceCoverageErrorReason,
): string {
  if (typeof value !== 'string') throw new PipelineWorkflowSourceCoverageError(reason);
  try {
    if (repositoryRelativePath(value, 'invalid_input') !== value) {
      throw new PipelineWorkflowSourceCoverageError(reason);
    }
    return value;
  } catch {
    throw new PipelineWorkflowSourceCoverageError(reason);
  }
}

export function isWorkflowPath(path: string): boolean {
  return /^\.github\/workflows\/[^/]+\.ya?ml$/u.test(path);
}

export function isDockerfilePath(path: string): boolean {
  const base = path.split('/').at(-1) ?? '';
  return (
    /^(?:Dockerfile|Containerfile)(?:\..+)?$/iu.test(base) ||
    /\.(?:dockerfile|containerfile)$/iu.test(base)
  );
}

function isNormalizedSarif(value: unknown): value is NormalizedSarif {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    candidate.format === 'sarif-2.1.0' &&
    candidate.source === 'static_tool' &&
    candidate.evidenceLevel === 'static_tool' &&
    Array.isArray(candidate.results)
  );
}

function parseScope(value: unknown): PipelineRunScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PipelineWorkflowSourceCoverageError('invalid_scope');
  }
  const candidate = value as Record<string, unknown>;
  if (!isPositiveSafeInt(candidate.repositoryId) || !isValidHeadSha(candidate.headSha)) {
    throw new PipelineWorkflowSourceCoverageError('invalid_scope');
  }
  return Object.freeze({
    repositoryId: candidate.repositoryId,
    headSha: candidate.headSha,
  });
}

function parseChangedPaths(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new PipelineWorkflowSourceCoverageError('invalid_input');
  }
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const item of value) {
    const path = checkedRepoPath(item, 'invalid_input');
    if (seen.has(path)) {
      throw new PipelineWorkflowSourceCoverageError('invalid_input');
    }
    seen.add(path);
    paths.push(path);
  }
  return paths.sort();
}

function parseMappings(value: unknown): {
  workflowIdsByPath: Map<string, Set<string>>;
  pathsByWorkflowId: Map<string, Set<string>>;
} {
  if (!Array.isArray(value)) {
    throw new PipelineWorkflowSourceCoverageError('invalid_mapping');
  }
  const workflowIdsByPath = new Map<string, Set<string>>();
  const pathsByWorkflowId = new Map<string, Set<string>>();
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new PipelineWorkflowSourceCoverageError('invalid_mapping');
    }
    const candidate = entry as Record<string, unknown>;
    if (!isValidWorkflowId(candidate.workflowId)) {
      throw new PipelineWorkflowSourceCoverageError('invalid_mapping');
    }
    const path = checkedRepoPath(candidate.path, 'invalid_mapping');
    let ids = workflowIdsByPath.get(path);
    if (!ids) {
      ids = new Set<string>();
      workflowIdsByPath.set(path, ids);
    }
    ids.add(candidate.workflowId);

    let paths = pathsByWorkflowId.get(candidate.workflowId);
    if (!paths) {
      paths = new Set<string>();
      pathsByWorkflowId.set(candidate.workflowId, paths);
    }
    paths.add(path);
  }
  return { workflowIdsByPath, pathsByWorkflowId };
}

function parseStaticReports(
  value: readonly PipelineStaticToolReport[] | undefined,
): Map<string, PipelineStaticToolReport> {
  const reports = new Map<string, PipelineStaticToolReport>();
  if (value === undefined) return reports;
  if (!Array.isArray(value)) {
    throw new PipelineWorkflowSourceCoverageError('invalid_input');
  }
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new PipelineWorkflowSourceCoverageError('invalid_input');
    }
    if (!KNOWN_TOOL_IDS.has(entry.toolId) || reports.has(entry.toolId)) {
      throw new PipelineWorkflowSourceCoverageError('conflicting_tool');
    }
    if (entry.headSha !== undefined && !isValidHeadSha(entry.headSha)) {
      throw new PipelineWorkflowSourceCoverageError('invalid_scope');
    }
    if (entry.normalized !== undefined) {
      if (!isNormalizedSarif(entry.normalized) || entry.normalized.tool?.name !== entry.toolId) {
        throw new PipelineWorkflowSourceCoverageError('invalid_input');
      }
    }
    let coveredFiles: readonly string[] | undefined;
    if (entry.coveredFiles !== undefined) {
      if (!Array.isArray(entry.coveredFiles)) {
        throw new PipelineWorkflowSourceCoverageError('invalid_input');
      }
      coveredFiles = Object.freeze(
        entry.coveredFiles.map((path: unknown) => checkedRepoPath(path, 'invalid_input')),
      );
    }
    reports.set(
      entry.toolId,
      Object.freeze({
        toolId: entry.toolId,
        ...(entry.headSha !== undefined ? { headSha: entry.headSha } : {}),
        ...(entry.normalized !== undefined ? { normalized: entry.normalized } : {}),
        ...(coveredFiles !== undefined ? { coveredFiles } : {}),
      }),
    );
  }
  return reports;
}

interface ResolvedToolState {
  status: 'succeeded' | 'failed' | 'missing' | 'wrong_head';
  reason?: string;
  normalized: NormalizedSarif | null;
  coveredFiles: Set<string>;
}

function resolveToolStates(
  scope: PipelineRunScope,
  packOutcomes: readonly PipelinePackOutcome[],
  staticReports: Map<string, PipelineStaticToolReport>,
): { states: Map<string, ResolvedToolState>; ignoredOtherHeadToolCount: number } {
  if (!Array.isArray(packOutcomes)) {
    throw new PipelineWorkflowSourceCoverageError('invalid_input');
  }
  const outcomesByTool = new Map<string, PipelinePackOutcome>();
  for (const outcome of packOutcomes) {
    if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) {
      throw new PipelineWorkflowSourceCoverageError('invalid_input');
    }
    if (!KNOWN_TOOL_IDS.has(outcome.toolId) || outcomesByTool.has(outcome.toolId)) {
      throw new PipelineWorkflowSourceCoverageError('conflicting_tool');
    }
    outcomesByTool.set(outcome.toolId, outcome);
  }

  let ignoredOtherHeadToolCount = 0;
  const states = new Map<string, ResolvedToolState>();

  for (const toolId of KNOWN_TOOL_IDS) {
    const outcome = outcomesByTool.get(toolId);
    const report = staticReports.get(toolId);

    if (!outcome) {
      states.set(toolId, { status: 'missing', normalized: null, coveredFiles: new Set() });
      continue;
    }

    if (outcome.status === 'failed') {
      states.set(toolId, {
        status: 'failed',
        reason: outcome.reason,
        normalized: null,
        coveredFiles: new Set(),
      });
      continue;
    }

    const receiptHeadSha = outcome.receipt?.snapshot?.headSha;
    if (receiptHeadSha !== scope.headSha) {
      ignoredOtherHeadToolCount += 1;
      states.set(toolId, { status: 'wrong_head', normalized: null, coveredFiles: new Set() });
      continue;
    }

    if (report?.headSha !== undefined && report.headSha !== scope.headSha) {
      ignoredOtherHeadToolCount += 1;
      states.set(toolId, { status: 'wrong_head', normalized: null, coveredFiles: new Set() });
      continue;
    }

    const outcomeEvidence = isNormalizedSarif(outcome.evidence) ? outcome.evidence : null;
    if (outcomeEvidence && outcomeEvidence.tool?.name !== toolId) {
      throw new PipelineWorkflowSourceCoverageError('invalid_input');
    }
    const normalized = report?.normalized ?? outcomeEvidence;
    const coveredFiles = new Set<string>(report?.coveredFiles ?? []);

    states.set(toolId, {
      status: 'succeeded',
      normalized,
      coveredFiles,
    });
  }

  return { states, ignoredOtherHeadToolCount };
}

function buildWorkflowToolCoverage(
  toolId: PipelineWorkflowToolId,
  state: ResolvedToolState,
  path: string,
): PipelineWorkflowToolCoverage {
  if (state.status !== 'succeeded') {
    return Object.freeze({
      toolId,
      status: state.status,
      ...(state.reason !== undefined ? { reason: state.reason } : {}),
      source: null,
      evidenceLevel: null,
      findingCount: 0,
      explicitFileCoverage: false,
    });
  }
  const findingCount = state.normalized
    ? state.normalized.results.filter((result) => result.path === path).length
    : 0;
  const explicitFileCoverage = state.coveredFiles.has(path);
  const covered = explicitFileCoverage || findingCount > 0;
  return Object.freeze({
    toolId,
    status: covered ? 'covered' : 'unconfirmed',
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    findingCount,
    explicitFileCoverage,
  });
}

function buildHadolintSummary(
  state: ResolvedToolState,
  changedSet: Set<string>,
): PipelineHadolintSummary {
  if (state.status !== 'succeeded') {
    return Object.freeze({
      status: state.status,
      ...(state.reason !== undefined ? { reason: state.reason } : {}),
      source: null,
      evidenceLevel: null,
      dockerfileObservations: Object.freeze([]),
      nonDockerfileObservations: Object.freeze([]),
    });
  }

  const dockerfileObservations: PipelineHadolintObservation[] = [];
  const nonDockerfileObservations: PipelineHadolintObservation[] = [];

  for (const result of state.normalized?.results ?? []) {
    const docker = isDockerfilePath(result.path);
    const observation: PipelineHadolintObservation = Object.freeze({
      path: result.path,
      isDockerfile: docker,
      isChangedFile: changedSet.has(result.path),
      ruleId: result.ruleId,
      message: result.message,
      severity: result.severity,
      startLine: result.startLine,
      endLine: result.endLine,
      source: 'static_tool',
      evidenceLevel: 'static_tool',
    });
    if (docker) dockerfileObservations.push(observation);
    else nonDockerfileObservations.push(observation);
  }

  return Object.freeze({
    status: 'succeeded',
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    dockerfileObservations: Object.freeze(dockerfileObservations),
    nonDockerfileObservations: Object.freeze(nonDockerfileObservations),
  });
}

/**
 * Projects which changed GitHub Actions workflow files have both static analysis
 * (`actionlint` and `zizmor`) and Actions run history for the reviewed head.
 *
 * This internal helper operates purely on local normalized fixtures and caller-supplied
 * mappings. It does not fetch runs, execute tools, or infer test reproduction.
 */
export function projectPipelineWorkflowSourceCoverage(
  request: PipelineWorkflowSourceCoverageRequest,
): PipelineWorkflowSourceCoverage {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new PipelineWorkflowSourceCoverageError('invalid_input');
  }
  const scope = parseScope(request.scope);
  const changedPaths = parseChangedPaths(request.changedPaths);
  const changedSet = new Set(changedPaths);
  const { workflowIdsByPath, pathsByWorkflowId } = parseMappings(request.workflowMappings);
  const staticReports = parseStaticReports(request.staticReports);

  if (!request.runHistory || typeof request.runHistory !== 'object') {
    throw new PipelineWorkflowSourceCoverageError('invalid_input');
  }

  const { states, ignoredOtherHeadToolCount } = resolveToolStates(
    scope,
    request.packOutcomes,
    staticReports,
  );

  const workflowPaths = changedPaths.filter((path) => isWorkflowPath(path));

  interface ResolvedOwnership {
    path: string;
    ownership: 'mapped' | 'unmapped' | 'ambiguous';
    workflowId: string | null;
    workflowIds: readonly string[];
  }

  const ownershipList: ResolvedOwnership[] = workflowPaths.map((path) => {
    const ids = [...(workflowIdsByPath.get(path) ?? [])].sort();
    if (ids.length === 0) {
      return { path, ownership: 'unmapped', workflowId: null, workflowIds: Object.freeze([]) };
    }
    if (ids.length > 1) {
      return { path, ownership: 'ambiguous', workflowId: null, workflowIds: Object.freeze(ids) };
    }
    const onlyId = ids[0]!;
    const mappedPaths = pathsByWorkflowId.get(onlyId);
    if (mappedPaths && mappedPaths.size > 1) {
      return {
        path,
        ownership: 'ambiguous',
        workflowId: null,
        workflowIds: Object.freeze([onlyId]),
      };
    }
    return {
      path,
      ownership: 'mapped',
      workflowId: onlyId,
      workflowIds: Object.freeze([onlyId]),
    };
  });

  const mappedWorkflowIds = [
    ...new Set(
      ownershipList
        .filter((item): item is ResolvedOwnership & { workflowId: string } => {
          return item.ownership === 'mapped' && item.workflowId !== null;
        })
        .map((item) => item.workflowId),
    ),
  ].sort();

  const historyProjection =
    mappedWorkflowIds.length > 0
      ? projectPipelineRunHistory({
          scope,
          workflowIds: mappedWorkflowIds,
          records: request.runHistory.records,
          ...(request.runHistory.truncated !== undefined
            ? { truncated: request.runHistory.truncated }
            : {}),
        })
      : null;

  const historyByWorkflowId = new Map(
    (historyProjection?.workflows ?? []).map((workflow) => [workflow.workflowId, workflow]),
  );

  const actionlintState = states.get('actionlint')!;
  const zizmorState = states.get('zizmor')!;
  const hadolintState = states.get('hadolint')!;

  const workflows: PipelineWorkflowFileCoverage[] = ownershipList.map((item) => {
    const actionlint = buildWorkflowToolCoverage('actionlint', actionlintState, item.path);
    const zizmor = buildWorkflowToolCoverage('zizmor', zizmorState, item.path);

    const coveredCount =
      (actionlint.status === 'covered' ? 1 : 0) + (zizmor.status === 'covered' ? 1 : 0);
    const staticStatus: 'covered' | 'partial' | 'missing' =
      coveredCount === 2 ? 'covered' : coveredCount === 1 ? 'partial' : 'missing';

    let history: PipelineWorkflowHistorySummary;
    if (item.ownership === 'unmapped') {
      history = Object.freeze({
        status: 'unmapped',
        workflowId: null,
        workflowIds: Object.freeze([]),
        hasObservedRuns: false,
        runCount: 0,
        pendingRunCount: 0,
        completedRunCount: 0,
        runs: Object.freeze([]),
      });
    } else if (item.ownership === 'ambiguous') {
      history = Object.freeze({
        status: 'ambiguous',
        workflowId: null,
        workflowIds: item.workflowIds,
        hasObservedRuns: false,
        runCount: 0,
        pendingRunCount: 0,
        completedRunCount: 0,
        runs: Object.freeze([]),
      });
    } else {
      const projected = historyByWorkflowId.get(item.workflowId!)!;
      const pendingRunCount = projected.runs.filter((run) => run.state === 'pending').length;
      const completedRunCount = projected.runs.filter((run) => run.state === 'completed').length;
      history = Object.freeze({
        status: projected.status,
        workflowId: item.workflowId,
        workflowIds: item.workflowIds,
        hasObservedRuns: projected.runs.length > 0,
        runCount: projected.runs.length,
        pendingRunCount,
        completedRunCount,
        runs: projected.runs,
      });
    }

    const hasStaticAndHistory =
      staticStatus === 'covered' &&
      (history.status === 'completed' || history.status === 'pending');

    return Object.freeze({
      path: item.path,
      ownership: item.ownership,
      workflowId: item.workflowId,
      workflowIds: item.workflowIds,
      staticAnalysis: Object.freeze({
        actionlint,
        zizmor,
        status: staticStatus,
      }),
      history,
      hasStaticAndHistory,
      testReproductionInferred: false,
    });
  });

  const ignoredOtherHeadRunCount =
    historyProjection?.ignoredOtherHeadCount ??
    request.runHistory.records.filter((record) => {
      if (record.repositoryId !== scope.repositoryId) {
        throw new PipelineWorkflowSourceCoverageError('invalid_scope');
      }
      return record.headSha !== scope.headSha;
    }).length;

  return Object.freeze({
    scope,
    workflows: Object.freeze(workflows),
    hadolint: buildHadolintSummary(hadolintState, changedSet),
    historyProjection,
    ignoredOtherHeadToolCount,
    ignoredOtherHeadRunCount,
    ignoredUnrelatedWorkflowRunCount: historyProjection?.ignoredUnrelatedWorkflowCount ?? 0,
    testReproductionInferred: false,
  });
}
