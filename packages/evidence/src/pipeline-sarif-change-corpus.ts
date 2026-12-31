import {
  indexChangedLines,
  matchChange,
  type ChangedFile,
  type ChangeMatch,
} from './changed-lines.js';
import { repositoryRelativePath } from './changed-lines.js';
import { runPipelinePackReports, type PipelinePackOutcome } from './pipeline-pack.js';
import { NormalizationError, normalizeSarif, type NormalizedSarif } from './sarif.js';
import type { ToolPackPorts } from './tool-pack-runner.js';

export const PIPELINE_SARIF_CHANGE_CORPUS_VERSION = '1.0.0';
export const PIPELINE_SARIF_CHANGE_CORPUS_ID = 'pipeline-sarif-change-corpus-v1';
export const PIPELINE_SARIF_REPLAY_COMMAND =
  'pnpm --filter @ctr/evidence exec vitest run test/pipeline-sarif-change-corpus.test.ts --maxWorkers=1';

export type PipelineToolId = 'actionlint' | 'zizmor' | 'hadolint';
export type PipelineFindingStatus = 'new' | 'carried' | 'repaired' | 'inconclusive';
export type PipelineInconclusiveReason =
  | 'base_failed'
  | 'head_failed'
  | 'both_failed'
  | 'tool_version_mismatch'
  | 'configuration_mismatch'
  | 'unmapped_line';

const PIPELINE_TOOL_IDS: ReadonlySet<string> = new Set<PipelineToolId>([
  'actionlint',
  'zizmor',
  'hadolint',
]);

const DEFAULT_TENANT_ID = '11111111-1111-1111-1111-111111111111';
const DEFAULT_REVIEW_RUN_ID = '22222222-2222-2222-2222-222222222222';
const DEFAULT_EXPIRES_AT = '2030-01-01T00:00:00.000Z';

/**
 * Explicit one-to-one line mapping between base and head revisions.
 * - `{ path, baseLine: B, headLine: H }`: surviving line correspondence.
 * - `{ path, baseLine: null, headLine: H }`: newly inserted head line.
 * - `{ path, baseLine: B, headLine: null }`: explicitly deleted base line.
 * Any line omitted from this list is treated as unmapped (inconclusive).
 */
export interface PipelineLineCorrespondence {
  readonly path: string;
  readonly baseLine: number | null;
  readonly headLine: number | null;
}

export interface PipelineSarifToolInput {
  readonly toolId: PipelineToolId;
  readonly version: string;
  readonly configurationRef: string;
  readonly artifactId: string;
  readonly report: string | { readonly status: 'failed' };
}

export interface PipelineSarifRevisionInput {
  readonly revision: string;
  readonly headSha: string;
  readonly snapshotId: string;
  readonly contentHash: string;
  readonly tools: readonly PipelineSarifToolInput[];
}

export interface PipelineSarifFindingLabel {
  readonly caseId: string;
  readonly tool: PipelineToolId;
  readonly rule: string;
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly status: PipelineFindingStatus;
  readonly change: ChangeMatch | 'base_only';
  readonly reason?: PipelineInconclusiveReason;
}

export interface PipelineSarifToolComparison {
  readonly caseId: string;
  readonly toolId: PipelineToolId;
  readonly status: 'compared' | 'inconclusive';
  readonly reason?: Exclude<PipelineInconclusiveReason, 'unmapped_line'>;
  readonly baseVersion: string;
  readonly headVersion: string;
  readonly baseFailureReason?: string;
  readonly headFailureReason?: string;
}

export interface PipelineSarifChangeCase {
  readonly id: string;
  readonly description: string;
  readonly changedFiles: readonly ChangedFile[];
  readonly lineCorrespondences: readonly PipelineLineCorrespondence[];
  readonly base: PipelineSarifRevisionInput;
  readonly head: PipelineSarifRevisionInput;
  readonly expectedFindings: readonly PipelineSarifFindingLabel[];
  readonly expectedToolComparisons: readonly PipelineSarifToolComparison[];
}

export interface PipelineSarifChangeCorpus {
  readonly schemaVersion: 1;
  readonly corpusId: typeof PIPELINE_SARIF_CHANGE_CORPUS_ID;
  readonly agentId: 'pipeline-guard';
  readonly checkerVersion: typeof PIPELINE_SARIF_CHANGE_CORPUS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly isProductionFloor: false;
  readonly replayCommand: string;
  readonly scope: string;
  readonly cases: readonly PipelineSarifChangeCase[];
}

export interface PipelineSarifScore {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

export interface PipelineSarifCaseReplay {
  readonly caseId: string;
  readonly evidenceLevel: 'static_tool';
  readonly findings: readonly PipelineSarifFindingLabel[];
  readonly toolComparisons: readonly PipelineSarifToolComparison[];
  readonly baseOutcomes: readonly PipelinePackOutcome[];
  readonly headOutcomes: readonly PipelinePackOutcome[];
}

interface CorrespondenceIndex {
  readonly baseToHead: ReadonlyMap<string, number | null>;
  readonly headToBase: ReadonlyMap<string, number | null>;
}

function lineKey(path: string, line: number): string {
  return `${path}\0${line}`;
}

function isPositiveSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

/** Validates and indexes explicit one-to-one line correspondences. */
export function indexLineCorrespondences(
  entries: readonly PipelineLineCorrespondence[],
): CorrespondenceIndex {
  if (!Array.isArray(entries)) throw new NormalizationError('invalid_input');
  const baseToHead = new Map<string, number | null>();
  const headToBase = new Map<string, number | null>();
  for (const entry of entries) {
    if (!entry || typeof entry.path !== 'string') throw new NormalizationError('invalid_input');
    const path = repositoryRelativePath(entry.path, 'invalid_input');
    if (path !== entry.path) throw new NormalizationError('invalid_input');
    const hasBase = entry.baseLine !== null;
    const hasHead = entry.headLine !== null;
    if (!hasBase && !hasHead) throw new NormalizationError('invalid_input');
    if (hasBase && !isPositiveSafeInt(entry.baseLine)) {
      throw new NormalizationError('invalid_input');
    }
    if (hasHead && !isPositiveSafeInt(entry.headLine)) {
      throw new NormalizationError('invalid_input');
    }
    if (hasBase) {
      const bKey = lineKey(path, entry.baseLine!);
      if (baseToHead.has(bKey)) throw new NormalizationError('invalid_input');
      baseToHead.set(bKey, entry.headLine);
    }
    if (hasHead) {
      const hKey = lineKey(path, entry.headLine!);
      if (headToBase.has(hKey)) throw new NormalizationError('invalid_input');
      headToBase.set(hKey, entry.baseLine);
    }
  }
  return { baseToHead, headToBase };
}

function findingIdentityKey(
  toolId: PipelineToolId,
  ruleId: string,
  path: string,
  startLine: number,
  endLine: number,
): string {
  return JSON.stringify([toolId, ruleId, path, startLine, endLine]);
}

function mapSpan(
  index: ReadonlyMap<string, number | null>,
  path: string,
  startLine: number,
  endLine: number,
):
  | { readonly kind: 'mapped'; readonly startLine: number; readonly endLine: number }
  | {
      readonly kind: 'inserted_or_deleted';
    }
  | { readonly kind: 'unmapped' } {
  const firstKey = lineKey(path, startLine);
  if (!index.has(firstKey)) return { kind: 'unmapped' };
  const mappedStart = index.get(firstKey)!;
  if (mappedStart === null) {
    for (let line = startLine + 1; line <= endLine; line++) {
      const k = lineKey(path, line);
      if (!index.has(k) || index.get(k) !== null) return { kind: 'unmapped' };
    }
    return { kind: 'inserted_or_deleted' };
  }
  for (let line = startLine + 1; line <= endLine; line++) {
    const k = lineKey(path, line);
    if (!index.has(k)) return { kind: 'unmapped' };
    const mapped = index.get(k)!;
    if (mapped !== mappedStart + (line - startLine)) return { kind: 'unmapped' };
  }
  return {
    kind: 'mapped',
    startLine: mappedStart,
    endLine: mappedStart + (endLine - startLine),
  };
}

function createLocalPorts(revision: PipelineSarifRevisionInput): ToolPackPorts {
  const reportByTool = new Map<string, string | { readonly status: 'failed' }>();
  for (const tool of revision.tools) reportByTool.set(tool.toolId, tool.report);
  return {
    async execute({ toolId }) {
      const report = reportByTool.get(toolId);
      if (typeof report !== 'string') return { status: 'failed' };
      return { status: 'succeeded', report: Buffer.from(report, 'utf8') };
    },
    async ingest(input) {
      return normalizeSarif(input.sarif!, input.provenance) as never;
    },
  };
}

async function runRevision(
  revision: PipelineSarifRevisionInput,
  changedFiles: readonly ChangedFile[],
): Promise<PipelinePackOutcome[]> {
  const binding = {
    tenantId: DEFAULT_TENANT_ID,
    reviewRunId: DEFAULT_REVIEW_RUN_ID,
    headSha: revision.headSha,
  };
  const snapshot = {
    ...binding,
    snapshotId: revision.snapshotId,
    contentHash: revision.contentHash,
  };
  return runPipelinePackReports(
    {
      pack: {
        schemaVersion: 1,
        tools: Object.fromEntries(
          revision.tools.map((tool) => [
            tool.toolId,
            { version: tool.version, normalizer: 'sarif' as const },
          ]),
        ),
      },
      snapshot,
      expiresAt: DEFAULT_EXPIRES_AT,
      changedFiles,
      tools: revision.tools.map((tool) => ({
        toolId: tool.toolId,
        version: tool.version,
        configurationRef: tool.configurationRef,
        binding: { ...binding, artifactId: tool.artifactId },
      })),
    },
    createLocalPorts(revision),
  );
}

/** Validates structural invariants of a synthetic PipelineGuard SARIF change corpus. */
export function validatePipelineSarifChangeCorpus(corpus: PipelineSarifChangeCorpus): void {
  if (!corpus || corpus.schemaVersion !== 1) throw new NormalizationError('invalid_input');
  if (corpus.corpusId !== PIPELINE_SARIF_CHANGE_CORPUS_ID) {
    throw new NormalizationError('invalid_input');
  }
  if (corpus.agentId !== 'pipeline-guard') throw new NormalizationError('invalid_input');
  if (corpus.checkerVersion !== PIPELINE_SARIF_CHANGE_CORPUS_VERSION) {
    throw new NormalizationError('invalid_input');
  }
  if (corpus.evidenceLevel !== 'static_tool') throw new NormalizationError('invalid_input');
  if (corpus.isProductionFloor !== false) throw new NormalizationError('invalid_input');
  if (!corpus.replayCommand.includes('pipeline-sarif-change-corpus.test.ts')) {
    throw new NormalizationError('invalid_input');
  }
  const caseIds = new Set<string>();
  for (const entry of corpus.cases) {
    if (!entry.id || caseIds.has(entry.id)) throw new NormalizationError('invalid_input');
    caseIds.add(entry.id);
    indexChangedLines(entry.changedFiles);
    indexLineCorrespondences(entry.lineCorrespondences);
    for (const tool of [...entry.base.tools, ...entry.head.tools]) {
      if (!PIPELINE_TOOL_IDS.has(tool.toolId)) throw new NormalizationError('invalid_input');
    }
    for (const label of entry.expectedFindings) {
      if (label.caseId !== entry.id) throw new NormalizationError('invalid_input');
    }
    for (const comparison of entry.expectedToolComparisons) {
      if (comparison.caseId !== entry.id) throw new NormalizationError('invalid_input');
    }
  }
}

/**
 * Replays one paired base/head case through `runPipelinePackReports` with local
 * tool ports and compares normalized SARIF diagnostics using explicit one-to-one
 * line correspondences and `(tool, rule, path, startLine, endLine)` identity.
 */
export async function replayPipelineSarifChangeCase(
  entry: PipelineSarifChangeCase,
): Promise<PipelineSarifCaseReplay> {
  const changedIndex = indexChangedLines(entry.changedFiles);
  const correspondences = indexLineCorrespondences(entry.lineCorrespondences);
  const baseOutcomes = await runRevision(entry.base, []);
  const headOutcomes = await runRevision(entry.head, entry.changedFiles);

  const baseOutcomeByTool = new Map<string, PipelinePackOutcome>(
    baseOutcomes.map((outcome) => [outcome.toolId, outcome]),
  );
  const headOutcomeByTool = new Map<string, PipelinePackOutcome>(
    headOutcomes.map((outcome) => [outcome.toolId, outcome]),
  );
  const baseToolById = new Map(entry.base.tools.map((tool) => [tool.toolId, tool]));
  const headToolById = new Map(entry.head.tools.map((tool) => [tool.toolId, tool]));

  const toolIds = [
    ...new Set([...baseToolById.keys(), ...headToolById.keys()]),
  ].sort() as PipelineToolId[];

  const toolComparisons: PipelineSarifToolComparison[] = [];
  const findings: PipelineSarifFindingLabel[] = [];

  for (const toolId of toolIds) {
    const baseTool = baseToolById.get(toolId);
    const headTool = headToolById.get(toolId);
    const baseOutcome = baseOutcomeByTool.get(toolId);
    const headOutcome = headOutcomeByTool.get(toolId);

    const baseVersion = baseTool?.version ?? 'missing';
    const headVersion = headTool?.version ?? 'missing';

    const retainDiagnostics = (reason: PipelineInconclusiveReason): void => {
      for (const [outcome, isBase] of [
        [baseOutcome, true],
        [headOutcome, false],
      ] as const) {
        if (!outcome || outcome.status === 'failed') continue;
        const evidence = outcome.evidence as unknown as NormalizedSarif;
        for (const result of evidence.results) {
          findings.push(
            Object.freeze({
              caseId: entry.id,
              tool: toolId,
              rule: result.ruleId,
              path: result.path,
              startLine: result.startLine,
              endLine: result.endLine,
              status: 'inconclusive',
              change: isBase
                ? 'base_only'
                : matchChange(changedIndex, result.path, result.startLine),
              reason,
            }),
          );
        }
      }
    };

    if (
      !baseOutcome ||
      baseOutcome.status === 'failed' ||
      !headOutcome ||
      headOutcome.status === 'failed'
    ) {
      const baseFailed = !baseOutcome || baseOutcome.status === 'failed';
      const headFailed = !headOutcome || headOutcome.status === 'failed';
      const reason =
        baseFailed && headFailed ? 'both_failed' : baseFailed ? 'base_failed' : 'head_failed';
      toolComparisons.push(
        Object.freeze({
          caseId: entry.id,
          toolId,
          status: 'inconclusive',
          reason,
          baseVersion,
          headVersion,
          ...(baseOutcome && baseOutcome.status === 'failed'
            ? { baseFailureReason: baseOutcome.reason }
            : {}),
          ...(headOutcome && headOutcome.status === 'failed'
            ? { headFailureReason: headOutcome.reason }
            : {}),
        }),
      );
      retainDiagnostics(reason);
      continue;
    }

    if (baseTool!.version !== headTool!.version) {
      toolComparisons.push(
        Object.freeze({
          caseId: entry.id,
          toolId,
          status: 'inconclusive',
          reason: 'tool_version_mismatch',
          baseVersion,
          headVersion,
        }),
      );
      retainDiagnostics('tool_version_mismatch');
      continue;
    }

    if (baseTool!.configurationRef !== headTool!.configurationRef) {
      toolComparisons.push(
        Object.freeze({
          caseId: entry.id,
          toolId,
          status: 'inconclusive',
          reason: 'configuration_mismatch',
          baseVersion,
          headVersion,
        }),
      );
      retainDiagnostics('configuration_mismatch');
      continue;
    }

    toolComparisons.push(
      Object.freeze({
        caseId: entry.id,
        toolId,
        status: 'compared',
        baseVersion,
        headVersion,
      }),
    );

    const baseEvidence = baseOutcome.evidence as unknown as NormalizedSarif;
    const headEvidence = headOutcome.evidence as unknown as NormalizedSarif;

    // Index base findings as a multiset keyed by (toolId, ruleId, path, startLine, endLine).
    const availableBase = new Map<string, number[]>();
    baseEvidence.results.forEach((result, index) => {
      const key = findingIdentityKey(
        toolId,
        result.ruleId,
        result.path,
        result.startLine,
        result.endLine,
      );
      const list = availableBase.get(key) ?? [];
      list.push(index);
      availableBase.set(key, list);
    });
    const consumedBase = new Set<number>();

    for (const headResult of headEvidence.results) {
      const change = matchChange(changedIndex, headResult.path, headResult.startLine);
      const mapped = mapSpan(
        correspondences.headToBase,
        headResult.path,
        headResult.startLine,
        headResult.endLine,
      );
      if (mapped.kind === 'unmapped') {
        findings.push(
          Object.freeze({
            caseId: entry.id,
            tool: toolId,
            rule: headResult.ruleId,
            path: headResult.path,
            startLine: headResult.startLine,
            endLine: headResult.endLine,
            status: 'inconclusive',
            change,
            reason: 'unmapped_line',
          }),
        );
        continue;
      }

      if (mapped.kind === 'inserted_or_deleted') {
        findings.push(
          Object.freeze({
            caseId: entry.id,
            tool: toolId,
            rule: headResult.ruleId,
            path: headResult.path,
            startLine: headResult.startLine,
            endLine: headResult.endLine,
            status: 'new',
            change,
          }),
        );
        continue;
      }

      const key = findingIdentityKey(
        toolId,
        headResult.ruleId,
        headResult.path,
        mapped.startLine,
        mapped.endLine,
      );
      const candidates = availableBase.get(key);
      const matchIndex = candidates?.find((idx) => !consumedBase.has(idx));
      if (matchIndex !== undefined) {
        consumedBase.add(matchIndex);
        findings.push(
          Object.freeze({
            caseId: entry.id,
            tool: toolId,
            rule: headResult.ruleId,
            path: headResult.path,
            startLine: headResult.startLine,
            endLine: headResult.endLine,
            status: 'carried',
            change,
          }),
        );
      } else {
        findings.push(
          Object.freeze({
            caseId: entry.id,
            tool: toolId,
            rule: headResult.ruleId,
            path: headResult.path,
            startLine: headResult.startLine,
            endLine: headResult.endLine,
            status: 'new',
            change,
          }),
        );
      }
    }

    baseEvidence.results.forEach((baseResult, index) => {
      if (consumedBase.has(index)) return;
      const mapped = mapSpan(
        correspondences.baseToHead,
        baseResult.path,
        baseResult.startLine,
        baseResult.endLine,
      );
      if (mapped.kind === 'unmapped') {
        findings.push(
          Object.freeze({
            caseId: entry.id,
            tool: toolId,
            rule: baseResult.ruleId,
            path: baseResult.path,
            startLine: baseResult.startLine,
            endLine: baseResult.endLine,
            status: 'inconclusive',
            change: 'base_only',
            reason: 'unmapped_line',
          }),
        );
      } else {
        findings.push(
          Object.freeze({
            caseId: entry.id,
            tool: toolId,
            rule: baseResult.ruleId,
            path: baseResult.path,
            startLine: baseResult.startLine,
            endLine: baseResult.endLine,
            status: 'repaired',
            change: 'base_only',
          }),
        );
      }
    });
  }

  return Object.freeze({
    caseId: entry.id,
    evidenceLevel: 'static_tool',
    findings: Object.freeze(findings),
    toolComparisons: Object.freeze(toolComparisons),
    baseOutcomes: Object.freeze(baseOutcomes),
    headOutcomes: Object.freeze(headOutcomes),
  });
}

export function findingLabelKey(label: PipelineSarifFindingLabel): string {
  return JSON.stringify([
    label.caseId,
    label.tool,
    label.rule,
    label.path,
    label.startLine,
    label.endLine,
    label.status,
    label.change,
    label.reason ?? null,
  ]);
}

export function toolComparisonKey(comparison: PipelineSarifToolComparison): string {
  return JSON.stringify([
    comparison.caseId,
    comparison.toolId,
    comparison.status,
    comparison.reason ?? null,
    comparison.baseVersion,
    comparison.headVersion,
    comparison.baseFailureReason ?? null,
    comparison.headFailureReason ?? null,
  ]);
}

/** Exact one-to-one multiset scoring against independently written labels. */
export function scoreOneToOne<T>(
  expected: readonly T[],
  actual: readonly T[],
  keyOf: (item: T) => string,
): PipelineSarifScore {
  const remaining = expected.map(keyOf);
  let truePositives = 0;
  for (const item of actual) {
    const key = keyOf(item);
    const index = remaining.indexOf(key);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision:
      precisionDenominator > 0
        ? truePositives / precisionDenominator
        : expected.length === 0
          ? 1
          : null,
    recall:
      recallDenominator > 0 ? truePositives / recallDenominator : expected.length === 0 ? 1 : null,
  };
}
