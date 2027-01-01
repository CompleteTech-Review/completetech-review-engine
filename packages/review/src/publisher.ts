import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import {
  EVIDENCE_RANK,
  EvidenceLevelSchema,
  PolicyScopeSchema,
  SeveritySchema,
  WorkflowStateSchema,
  MAX_PUBLISHED_TEXT_LIMIT,
  SEVERITY_RANK,
  applyPublicationSignal,
  compareCodepoints,
  mapWorkflowStateToCheck,
  sanitizePublishedText,
} from '@ctr/core';
import type {
  AgentDecision,
  CheckConclusion,
  EffectiveFailureMode,
  Finding,
  FindingLifecycle,
  ResolutionEvent,
  ResolvedPolicy,
  ReviewEvent,
  ReviewEventPolicy,
  ReviewFailureMode,
  WorkflowState,
} from '@ctr/core';
import { AGGREGATE_CHECK_NAME, type ComposedCheck } from './check-run.js';
import type { MockReviewResult } from './types.js';
import { assessPolicyAuditSnapshot } from './policy-audit-evidence.js';
import {
  assertPublicationIdentity,
  parsePersistablePublicationOutputs,
  parsePublicationOutputs,
} from './publication-schema.js';
import {
  createDiffPositionResolver,
  type DiffPosition,
  type DiffPositionSnapshot,
  type DiffSide,
} from './diff-position.js';

/**
 * The database `github_publications.body` bound for the whole composed review.
 * Reuses the publication sanitizer's maximum so the two limits cannot drift.
 */
export const MAX_REVIEW_BODY_LENGTH = MAX_PUBLISHED_TEXT_LIMIT;

export class ReviewBodyTooLargeError extends Error {
  constructor(
    readonly length: number,
    readonly limit: number,
  ) {
    super(`composed review body is ${length} code points, above the ${limit}-code-point limit`);
    this.name = 'ReviewBodyTooLargeError';
  }
}

/**
 * Assert a composed review body fits the publication bound.
 *
 * The bound counts Unicode code points, matching PostgreSQL `char_length` on UTF-8,
 * so a non-BMP character counts once even though it uses two UTF-16 code units.
 * Exported so a live publisher can reuse the same check rather than reimplementing it.
 */
export function assertReviewBodyWithinLimit(body: string): void {
  const length = body.length <= MAX_REVIEW_BODY_LENGTH ? body.length : Array.from(body).length;
  if (length > MAX_REVIEW_BODY_LENGTH) {
    throw new ReviewBodyTooLargeError(length, MAX_REVIEW_BODY_LENGTH);
  }
}

export interface InlineComment extends DiffPosition {
  readonly body: string;
}

type Suggestion = { readonly expected: string; readonly replacement: string };

export interface DiffPositionContext {
  readonly snapshot: DiffPositionSnapshot;
  /**
   * Explicit dry-run replacements keyed by finding occurrence. Both texts use
   * LF-delimited whole lines without a terminal newline. Replacements must pass
   * publication screening verbatim. This excludes text the prose sanitizer
   * escapes, including parentheses, brackets and braces. A rejected candidate
   * leaves the ordinary finding comment intact when its position is valid.
   */
  readonly suggestions?: ReadonlyMap<number, Suggestion>;
  /** Finding occurrence indexes avoid ambiguous routing when IDs are duplicated. */
  readonly ranges?: readonly {
    readonly findingIndex: number;
    readonly side: DiffSide;
    readonly startLine?: number;
  }[];
}

export interface NoiseBudget {
  readonly maxInlineComments: number;
  readonly evaluated: number;
  readonly inlineFindingIds: readonly string[];
  readonly summaryFindingIds: readonly string[];
}

export type ReviewCompletion = 'complete' | 'awaiting_human' | 'incomplete' | 'failed';

/**
 * The single consolidated review's summary. `reviewKey` is derived from the run, so a
 * caller can enforce one review per run; the counts and event/conclusion fields describe
 * exactly what was published, and `completion` distinguishes a finished review from a
 * human-gated, incomplete or failed run.
 */
export interface ConsolidatedReviewSummary {
  readonly reviewKey: string;
  readonly runId: string;
  readonly headSha: string;
  readonly workflowState: WorkflowState;
  readonly completion: ReviewCompletion;
  readonly decisionOutcome: AgentDecision['outcome'];
  readonly blocking: boolean;
  readonly requiresHuman: boolean;
  readonly findings: {
    readonly total: number;
    readonly inline: number;
    readonly summaryOnly: number;
  };
  readonly reviewEvent: ReviewEvent;
  readonly checkConclusion: CheckConclusion;
  readonly reviewEventPolicy: ReviewEventPolicy;
  readonly failureMode: ReviewFailureMode;
  readonly effectiveFailureMode: EffectiveFailureMode;
}

export interface DryRunPayload {
  readonly dryRun: true;
  readonly fingerprintIdentity: MockReviewResult['fingerprintIdentity'] | null;
  readonly instructionAssessment?: MockReviewResult['instructionAssessment'];
  readonly runId: string;
  readonly headSha: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly policy: ResolvedPolicy;
  readonly noiseBudget: NoiseBudget;
  readonly reviewEventPolicy: ReviewEventPolicy;
  readonly failureMode: ReviewFailureMode;
  readonly effectiveFailureMode: EffectiveFailureMode;
  readonly summary: ConsolidatedReviewSummary;
  readonly lifecycleEvents: readonly ResolutionEvent[];
  readonly review: {
    readonly event: ReviewEvent;
    readonly commit_id: string;
    readonly body: string;
    readonly comments: readonly InlineComment[];
  };
  readonly check: ComposedCheck;
  /** Offline execution previews only; these are not GitHub check runs or decisions. */
  readonly perAgentCheckPreviews?: readonly {
    readonly agentId: string;
    readonly headSha: string;
    readonly executionStatus: 'completed';
  }[];
  readonly writes: readonly never[];
}

interface BudgetedFindings {
  readonly inline: readonly { finding: Finding; comment: InlineComment }[];
  readonly summary: readonly Finding[];
  readonly budget: NoiseBudget;
}

interface PreparedSuggestion {
  readonly index: number;
  readonly path: string;
  readonly first: number;
  readonly end: number;
  readonly replacement: string;
  readonly lines: readonly string[];
  readonly hasFinalNewline: boolean;
}

function hasValidSuggestionSyntax(path: string, proposed: string): boolean {
  // Parse a prospective file in memory. The snapshot and worktree are read-only inputs.
  const isScript = /\.(?:[cm]?[jt]s|[jt]sx)$/u.test(path);
  const isJson = path.endsWith('.json');
  if (isScript || isJson) {
    try {
      if (isScript) {
        const diagnostics = ts.transpileModule(proposed, {
          fileName: path,
          compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ESNext },
          reportDiagnostics: true,
        }).diagnostics;
        if (
          diagnostics?.some((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
        ) {
          return false;
        }
      } else {
        JSON.parse(proposed);
      }
      return true;
    } catch {
      return false;
    }
  }
  return path.endsWith('.txt');
}

function applySuggestionEdits(
  lines: readonly string[],
  hasFinalNewline: boolean,
  edits: readonly PreparedSuggestion[],
): string {
  const proposedLines = [...lines];
  const sorted = [...edits].sort((left, right) => right.first - left.first);
  for (const edit of sorted) {
    proposedLines.splice(
      edit.first,
      edit.end - edit.first,
      ...(edit.replacement === '' ? [] : edit.replacement.split('\n')),
    );
  }
  if (hasFinalNewline && proposedLines.length > 0) proposedLines.push('');
  return proposedLines.join('\n');
}

function readSuggestionGetter(
  context: DiffPositionContext | undefined,
): ((index: number) => Suggestion | undefined) | undefined {
  try {
    const suggestions = context?.suggestions;
    if (!suggestions) return undefined;
    const get = suggestions.get;
    return typeof get === 'function' ? get.bind(suggestions) : undefined;
  } catch {
    return undefined;
  }
}

function prepareSuggestion(
  getCandidate: (index: number) => Suggestion | undefined,
  index: number,
  position: DiffPosition,
  contentFor: (path: string) => string | null,
): PreparedSuggestion | null {
  if (position.side !== 'RIGHT') return null;
  let expected: string;
  let replacement: string;
  try {
    const candidate = getCandidate(index);
    if (!candidate) return null;
    ({ expected, replacement } = candidate);
  } catch {
    return null;
  }
  if (
    typeof expected !== 'string' ||
    typeof replacement !== 'string' ||
    expected === replacement ||
    replacement.length > 4096 ||
    replacement.endsWith('\n') ||
    replacement.includes('`') ||
    /\p{Cc}/u.test(replacement.replaceAll('\n', '')) ||
    sanitizePublishedText(replacement, { maxLength: 4096 }) !== replacement
  ) {
    return null;
  }

  const content = contentFor(position.path);
  if (typeof content !== 'string' || content.includes('\r')) return null;

  const lines = content.split('\n');
  const hasFinalNewline = content.endsWith('\n');
  if (hasFinalNewline) lines.pop();
  const first = (position.start_line ?? position.line) - 1;
  const end = position.line;
  if (lines.slice(first, end).join('\n') !== expected) return null;

  const prepared: PreparedSuggestion = {
    index,
    path: position.path,
    first,
    end,
    replacement,
    lines,
    hasFinalNewline,
  };
  if (
    !hasValidSuggestionSyntax(
      position.path,
      applySuggestionEdits(lines, hasFinalNewline, [prepared]),
    )
  ) {
    return null;
  }

  return prepared;
}

function formatSuggestion(replacement: string): string {
  return '\n\n```suggestion\n' + (replacement === '' ? '' : replacement + '\n') + '```';
}

function renderSuggestions(
  selected: readonly { readonly index: number; readonly position: DiffPosition | null }[],
  context: DiffPositionContext | undefined,
  contentFor: (path: string) => string | null,
): Map<number, string> {
  const rendered = new Map<number, string>();
  if (!selected.some(({ position }) => position?.side === 'RIGHT')) return rendered;
  const getCandidate = readSuggestionGetter(context);
  if (!getCandidate) return rendered;

  const byFile = new Map<string, PreparedSuggestion[]>();
  for (const { index, position } of selected) {
    if (!position) continue;
    const prepared = prepareSuggestion(getCandidate, index, position, contentFor);
    if (!prepared) continue;
    const group = byFile.get(prepared.path);
    if (group) {
      group.push(prepared);
    } else {
      byFile.set(prepared.path, [prepared]);
    }
  }

  for (const [path, edits] of byFile) {
    const overlapping = new Set<number>();
    for (let leftIndex = 0; leftIndex < edits.length; leftIndex++) {
      for (let rightIndex = leftIndex + 1; rightIndex < edits.length; rightIndex++) {
        const left = edits[leftIndex]!;
        const right = edits[rightIndex]!;
        if (left.first < right.end && right.first < left.end) {
          overlapping.add(left.index);
          overlapping.add(right.index);
        }
      }
    }

    const nonOverlapping = edits.filter((edit) => !overlapping.has(edit.index));
    if (nonOverlapping.length === 0) continue;

    if (nonOverlapping.length > 1) {
      const sample = nonOverlapping[0]!;
      const combined = applySuggestionEdits(sample.lines, sample.hasFinalNewline, nonOverlapping);
      if (!hasValidSuggestionSyntax(path, combined)) {
        continue;
      }
    }

    for (const edit of nonOverlapping) {
      rendered.set(edit.index, formatSuggestion(edit.replacement));
    }
  }

  return rendered;
}

function snapshotFindings(findings: readonly Finding[]): Finding[] {
  return findings.map((finding) => ({
    id: finding.id,
    fingerprint: finding.fingerprint,
    agentId: finding.agentId,
    title: finding.title,
    body: finding.body,
    severity: finding.severity,
    evidenceLevel: finding.evidenceLevel,
    confidence: finding.confidence,
    file: finding.file,
    line: finding.line,
    status: finding.status,
    headSha: finding.headSha,
  }));
}

function snapshotPolicy({ values, provenance, layers }: ResolvedPolicy): ResolvedPolicy {
  const { allowedProviders } = values;
  const capturedValues: ResolvedPolicy['values'] = {
    minimumEvidenceLevel: values.minimumEvidenceLevel,
    minimumSeverity: values.minimumSeverity,
    minimumConfidence: values.minimumConfidence,
    maxInlineComments: values.maxInlineComments,
    requireVerifier: values.requireVerifier,
    requireDataIsolation: values.requireDataIsolation,
    mandatoryAgents: [...values.mandatoryAgents],
    allowedProviders: allowedProviders === null ? null : [...allowedProviders],
    maxReviewUnits: values.maxReviewUnits,
  };
  const fields = Object.keys(capturedValues) as (keyof typeof capturedValues)[];
  return {
    values: capturedValues,
    provenance: Object.fromEntries(
      fields.map((field) => [field, provenance[field]]),
    ) as ResolvedPolicy['provenance'],
    layers: layers.map(({ scope, version }) => ({ scope, version })),
  };
}

type NoiseBudgetInput = Pick<
  MockReviewResult,
  'repository' | 'pullRequestNumber' | 'headSha' | 'policy' | 'instructionAssessment'
>;

type ReviewSnapshot = ReturnType<typeof snapshotReviewResult>;

function snapshotReviewResult(result: MockReviewResult) {
  const { tenantId, repository, pullRequestNumber, headSha, runId } = result;
  const { fingerprintIdentity } = result;
  const capturedIdentity = fingerprintIdentity
    ? { algorithm: fingerprintIdentity.algorithm, anchorCodec: fingerprintIdentity.anchorCodec }
    : null;
  const { instructionAssessment } = result;
  const { state, requiresHuman, specialistResults } = result.workflowState;
  const specialists = specialistResults.map(({ agentId, required, status }) => ({
    agentId,
    required,
    status,
  }));
  const { blocking, outcome, evaluations, mandatoryTools } = result.decision;
  const { key, version } = result.execution.agent;
  return {
    tenantId,
    repository,
    pullRequestNumber,
    headSha,
    runId,
    fingerprintIdentity: capturedIdentity,
    ...(instructionAssessment === undefined
      ? {}
      : {
          instructionAssessment: {
            sourceKind: instructionAssessment.sourceKind,
            file: instructionAssessment.file,
            headSha: instructionAssessment.headSha,
            producer: instructionAssessment.producer,
            version: instructionAssessment.version,
            findingIds: [...instructionAssessment.findingIds],
          },
        }),
    findings: snapshotFindings(result.findings),
    policy: snapshotPolicy(result.policy),
    agent: { key, version },
    decision: { blocking, outcome },
    blockingFindingPresent: evaluations.some((evaluation) => evaluation.blocking),
    requiredWorkAffected:
      specialists.some((specialist) => specialist.required && specialist.status !== 'completed') ||
      mandatoryTools.some((tool) => tool.required && tool.status !== 'passed'),
    lifecycleEvents: planLifecycleEvents(result.lifecycles),
    workflowState: { state, requiresHuman, specialistResults: specialists },
    reviewEventPolicy: result.reviewEventPolicy,
    failureMode: result.failureMode,
  };
}

/**
 * Apply the resolved policy thresholds and the inline-comment budget. Findings below
 * the evidence/severity/confidence floor, and findings beyond `maxInlineComments`,
 * stay in the consolidated review/check and dashboard data rather than becoming inline
 * comments.
 *
 * This is the display/publishing threshold, not the merge-blocking floor. A relaxed
 * display policy can widen which findings are shown as inline comments, but
 * `evaluateBlocking` independently clamps merge blocking to
 * `MINIMUM_BLOCKING_EVIDENCE_LEVEL` (`static_tool`), and the policy resolver rejects a
 * layer that tries to relax the platform floor in the first place.
 */
export function applyNoiseBudget(
  result: MockReviewResult,
  context?: DiffPositionContext,
): BudgetedFindings {
  return selectNoiseBudget(result, snapshotFindings(result.findings), context).budgeted;
}

function indexDiffRanges(ranges: DiffPositionContext['ranges'], findingCount: number) {
  const byIndex = new Map<number, { side: DiffSide; startLine: number | undefined } | null>();
  if (ranges === undefined) return byIndex;
  if (!Array.isArray(ranges)) return null;
  const count = ranges.length;
  if (count > findingCount) return null;
  for (let index = 0; index < count; index++) {
    const range = ranges[index];
    if (!range || typeof range !== 'object') return null;
    const { findingIndex, side, startLine } = range;
    if (
      !Number.isSafeInteger(findingIndex) ||
      findingIndex < 0 ||
      findingIndex >= findingCount ||
      (side !== 'LEFT' && side !== 'RIGHT') ||
      (startLine !== undefined && (!Number.isSafeInteger(startLine) || startLine <= 0))
    )
      return null;
    byIndex.set(findingIndex, byIndex.has(findingIndex) ? null : { side, startLine });
  }
  return byIndex;
}

function selectNoiseBudget(
  result: NoiseBudgetInput,
  findings: readonly Finding[],
  context?: DiffPositionContext,
  history?: ReadonlySet<string>,
): { budgeted: BudgetedFindings; fingerprints: readonly string[] } {
  const { values } = result.policy;
  const { maxInlineComments } = values;
  const byIndex = indexDiffRanges(context?.ranges, findings.length);
  const resolve = createDiffPositionResolver(byIndex ? context?.snapshot : undefined, result);
  const positionFor = (finding: Finding, index: number) => {
    const range = byIndex?.get(index);
    if (range === null) return null;
    return resolve({
      file: finding.file,
      headSha: finding.headSha,
      ...(finding.line === undefined ? {} : { line: finding.line }),
      ...(range
        ? {
            side: range.side,
            ...(range.startLine === undefined ? {} : { startLine: range.startLine }),
          }
        : {}),
    });
  };
  const positioned = findings.map((finding, index) => ({
    finding,
    index,
    position: positionFor(finding, index),
  }));
  const ranked = positioned
    .filter(
      ({ finding, position }) =>
        position !== null &&
        !result.instructionAssessment?.findingIds.includes(finding.id) &&
        EVIDENCE_RANK[finding.evidenceLevel] >= EVIDENCE_RANK[values.minimumEvidenceLevel] &&
        SEVERITY_RANK[finding.severity] >= SEVERITY_RANK[values.minimumSeverity] &&
        finding.confidence >= values.minimumConfidence,
    )
    .sort((left, right) => {
      const severity = SEVERITY_RANK[right.finding.severity] - SEVERITY_RANK[left.finding.severity];
      if (severity !== 0) {
        return severity;
      }
      const confidence = right.finding.confidence - left.finding.confidence;
      if (confidence !== 0) {
        return confidence;
      }
      const id = compareCodepoints(left.finding.id, right.finding.id);
      return id !== 0 ? id : left.index - right.index;
    });

  const seen = new Set(history);
  const selected = (
    history
      ? ranked.filter(({ finding: { fingerprint } }) => {
          if (seen.has(fingerprint)) return false;
          seen.add(fingerprint);
          return true;
        })
      : ranked
  ).slice(0, maxInlineComments);
  const selectedIndexes = new Set(selected.map(({ index }) => index));
  const fingerprints = selected.map(({ finding }) => finding.fingerprint);
  const suggestions = renderSuggestions(selected, context, resolve.contentFor);
  const inline = selected.map(({ finding, index, position }) => {
    const title = sanitizePublishedText(finding.title, { maxLength: 500 });
    const text = sanitizePublishedText(finding.body);
    const suffix = suggestions.get(index) ?? '';
    return {
      finding,
      comment: {
        ...position!,
        body: `**${finding.severity.toUpperCase()} · ${finding.evidenceLevel}**\n\n${title}\n\n${text}${suffix}`,
      },
    };
  });

  // Partition by occurrence, not by ID set: duplicate IDs must leave exactly the
  // unselected occurrences in the summary, even when their eligibility differs.
  const summary = findings.filter((_, index) => !selectedIndexes.has(index));

  return {
    fingerprints,
    budgeted: {
      inline,
      summary,
      budget: {
        maxInlineComments,
        evaluated: findings.length,
        inlineFindingIds: selected.map(({ finding }) => finding.id),
        summaryFindingIds: summary.map((finding) => finding.id),
      },
    },
  };
}

function findingRow(finding: Finding, cards?: ReadonlyMap<string, string>): string {
  const location = finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;
  const safeLocation = sanitizePublishedText(location, { maxLength: 500, singleLine: true });
  const safeTitle = sanitizePublishedText(finding.title, { maxLength: 500, singleLine: true });
  const card = cards?.get(finding.id);
  return `| ${finding.severity} | ${finding.evidenceLevel} | ${safeLocation} | ${safeTitle}${card ? `<br>${card}` : ''} |`;
}

function completionFor(state: WorkflowState): ReviewCompletion {
  switch (state) {
    case 'approved':
    case 'approved_with_notes':
    case 'changes_requested':
      return 'complete';
    case 'disputed':
    case 'human_review':
      return 'awaiting_human';
    case 'incomplete':
      return 'incomplete';
    case 'failed':
      return 'failed';
  }
}

function decisionLabel(result: ReviewSnapshot): string {
  const blockerSuffix = result.blockingFindingPresent ? '; blocking findings present' : '';
  if (result.workflowState.state === 'incomplete') {
    return `incomplete — required work is missing, skipped, or inconsistent${blockerSuffix}`;
  }
  if (result.workflowState.state === 'failed') {
    return `failed — required work did not complete${blockerSuffix}`;
  }
  if (result.workflowState.state === 'human_review') {
    return `human review required${blockerSuffix}`;
  }
  if (result.workflowState.state === 'disputed') {
    return `disputed — human decision required${blockerSuffix}`;
  }
  return result.decision.blocking
    ? 'blocking — merge-blocking findings or failed required work'
    : 'non-blocking';
}

function renderReviewBody(
  result: ReviewSnapshot,
  budgeted: BudgetedFindings,
  cards?: ReadonlyMap<string, string>,
): string {
  const repository = sanitizePublishedText(result.repository, {
    maxLength: 200,
    singleLine: true,
  });
  const agent = sanitizePublishedText(`${result.agent.key}@${result.agent.version}`, {
    maxLength: 200,
    singleLine: true,
  });
  const policy =
    result.policy.layers
      .map(
        (layer) =>
          `${layer.scope}@\u200B${sanitizePublishedText(layer.version, { maxLength: 50, singleLine: true })}`,
      )
      .join(' → ') || 'default';
  const lines = [
    `## CompleteTech Review — mock run`,
    '',
    `Reviewed \`${result.headSha}\` in ${repository}#${result.pullRequestNumber}.`,
    `Run: \`${result.runId}\` · agent ${agent}`,
    `Policy: ${policy}`,
    '',
    `**Workflow state: ${result.workflowState.state}.**`,
    `**Decision: ${decisionLabel(result)}.**`,
    `Findings: ${budgeted.inline.length + budgeted.summary.length} · inline ${budgeted.inline.length} · summary-only ${budgeted.summary.length} · completion ${completionFor(result.workflowState.state)}`,
    '',
  ];

  if (budgeted.inline.length > 0) {
    lines.push(
      '### Inline comments',
      '',
      '| Severity | Evidence | File | Finding |',
      '| --- | --- | --- | --- |',
    );
    lines.push(...budgeted.inline.map(({ finding }) => findingRow(finding, cards)));
    lines.push('');
  }

  lines.push(
    '### Summary-only findings',
    '',
    '| Severity | Evidence | File | Finding |',
    '| --- | --- | --- | --- |',
  );
  if (budgeted.summary.length === 0) {
    lines.push('| — | — | — | No summary-only findings. |');
  } else {
    lines.push(...budgeted.summary.map((finding) => findingRow(finding, cards)));
  }

  lines.push(
    '',
    '> Dry run: nothing was written to GitHub. Findings below the policy threshold or',
    '> beyond the inline-comment budget, or without a proven diff position, remain in this summary and the dashboard.',
  );

  return `${lines.join('\n')}\n`;
}

/**
 * Choose a chronologically valid timestamp for a dry-run planned publication event.
 * Uses the current wall clock unless it stepped backward behind existing lifecycle
 * events, in which case it clamps to the latest existing event timestamp without
 * mutating history or bypassing shared chronology validation.
 */
function plannedPublicationOccurredAt(lifecycle: FindingLifecycle, nowMs: number): string {
  let plannedMs = nowMs;
  if (Array.isArray(lifecycle.events)) {
    for (const event of lifecycle.events) {
      if (typeof event?.occurredAt !== 'string') {
        continue;
      }
      const eventMs = Date.parse(event.occurredAt);
      if (Number.isFinite(eventMs) && eventMs > plannedMs) {
        plannedMs = eventMs;
      }
    }
  }
  return new Date(plannedMs).toISOString();
}

export const PLANNED_PUBLICATION_DETAILS = Object.freeze({
  actorType: 'github_app',
  actorId: 'ctr-app',
  reason: 'Review payload prepared for publication.',
});

function planLifecycleEvents(lifecycles: readonly FindingLifecycle[]): ResolutionEvent[] {
  const plannedAtMs = new Date().getTime();
  return lifecycles.flatMap((lifecycle) => {
    if (lifecycle.state !== 'confirmed') {
      return [];
    }
    const published = applyPublicationSignal(lifecycle, {
      published: true,
      ...PLANNED_PUBLICATION_DETAILS,
      occurredAt: plannedPublicationOccurredAt(lifecycle, plannedAtMs),
    });
    return published.events.slice(lifecycle.events.length);
  });
}

/**
 * Render the exact review and check payload a publisher would send, without sending
 * it. `writes` is deliberately empty and typed as `never[]` so a dry run cannot claim
 * a write.
 *
 * `previewPerAgentChecks` opts into offline previews for completed specialist results only.
 * Failed, missing and skipped statuses do not prove a completed execution here; previews
 * carry no check conclusion and never create or publish GitHub checks.
 *
 * `summary.workflowState` describes the check/merge decision; `lifecycleEvents` is the
 * publication plan. An accepted consensus can leave the summary disputed while planning
 * a published event for a confirmed lifecycle.
 */
export function renderDryRunPayload(
  result: MockReviewResult,
  context?: DiffPositionContext,
  options?: Readonly<{ previewPerAgentChecks?: boolean }>,
): DryRunPayload {
  return renderSelectedPayload(
    snapshotReviewResult(result),
    context,
    options?.previewPerAgentChecks === true,
  ).payload;
}

function renderSelectedPayload(
  result: ReviewSnapshot,
  context?: DiffPositionContext,
  previewPerAgentChecks = false,
  history?: ReadonlySet<string>,
  cards?: ReadonlyMap<string, string>,
): { payload: DryRunPayload; postedOnSuccess: readonly string[] } {
  assertPublicationIdentity({ runId: result.runId, headSha: result.headSha });
  if (!Number.isSafeInteger(result.pullRequestNumber) || result.pullRequestNumber <= 0) {
    throw new Error('invalid pull request number');
  }
  WorkflowStateSchema.parse(result.workflowState.state);
  for (const layer of result.policy.layers) PolicyScopeSchema.parse(layer.scope);
  for (const finding of result.findings) {
    SeveritySchema.parse(finding.severity);
    EvidenceLevelSchema.parse(finding.evidenceLevel);
    if (finding.line !== undefined && !Number.isSafeInteger(finding.line)) {
      throw new Error('invalid finding line');
    }
  }
  const { budgeted, fingerprints } = selectNoiseBudget(result, result.findings, context, history);
  const body = renderReviewBody(result, budgeted, cards);
  assertReviewBodyWithinLimit(body);
  // The core workflow guard forces `incomplete` when the aggregate decision is non-approved
  // and no specific signal explains it. Optional work never changes the aggregate, so it
  // cannot explain that state: an optional entry must not lift the conservative fallback.
  // Required work is already covered by requiredWorkAffected.
  const unexplainedNonApproved =
    result.workflowState.state === 'incomplete' &&
    (result.decision.blocking || result.decision.outcome !== 'non_blocking');
  const mandatoryAgentAffected = result.requiredWorkAffected || unexplainedNonApproved;
  const { blockingFindingPresent } = result;
  const mapping = mapWorkflowStateToCheck({
    state: result.workflowState.state,
    failureMode: result.failureMode,
    mandatoryAgentAffected,
    blockingFindingPresent,
  });
  const reviewEvent = result.reviewEventPolicy === 'state_driven' ? mapping.reviewEvent : 'COMMENT';
  const completion = completionFor(result.workflowState.state);
  const blockerSuffix = blockingFindingPresent ? '; blocking findings present' : '';
  const decisionSummary =
    completion === 'incomplete'
      ? `Incomplete run; required work is missing, skipped, or inconsistent${blockerSuffix}`
      : completion === 'failed'
        ? `Failed run; required work did not complete${blockerSuffix}`
        : result.workflowState.state === 'human_review'
          ? `Human review required${blockerSuffix}`
          : result.workflowState.state === 'disputed'
            ? `Disputed; human decision required${blockerSuffix}`
            : result.decision.blocking
              ? `${budgeted.budget.evaluated} finding(s); blocking decision`
              : 'No blocking findings';
  const incompleteOrFailed = completion === 'incomplete' || completion === 'failed';
  const failOpenOverride =
    mapping.effectiveFailureMode === 'fail_open' && !mapping.blocking && incompleteOrFailed
      ? '; check passed under fail-open'
      : '';
  // Effective fail_closed under a requested fail_open can only come from mandatory work,
  // so say that the requested relaxation was not applied rather than implying it passed.
  const failOpenNotApplied =
    mapping.requestedFailureMode === 'fail_open' &&
    mapping.effectiveFailureMode === 'fail_closed' &&
    incompleteOrFailed
      ? '; fail-open not applied because required work did not pass'
      : '';
  const summaryBody = `${decisionSummary}${failOpenOverride}${failOpenNotApplied}; workflow state ${result.workflowState.state}; completion ${completion}; ${result.headSha}`;
  const summary: ConsolidatedReviewSummary = {
    reviewKey: `run:${result.runId}`,
    runId: result.runId,
    headSha: result.headSha,
    workflowState: result.workflowState.state,
    completion,
    decisionOutcome: result.decision.outcome,
    blocking: mapping.blocking,
    requiresHuman: result.workflowState.requiresHuman,
    findings: {
      total: budgeted.budget.evaluated,
      inline: budgeted.inline.length,
      summaryOnly: budgeted.summary.length,
    },
    reviewEvent,
    checkConclusion: mapping.checkConclusion,
    reviewEventPolicy: result.reviewEventPolicy,
    failureMode: mapping.requestedFailureMode,
    effectiveFailureMode: mapping.effectiveFailureMode,
  };
  const payload: DryRunPayload = {
    dryRun: true,
    fingerprintIdentity: result.fingerprintIdentity ?? null,
    ...(result.instructionAssessment
      ? { instructionAssessment: result.instructionAssessment }
      : {}),
    runId: result.runId,
    headSha: result.headSha,
    repository: result.repository,
    pullRequestNumber: result.pullRequestNumber,
    policy: result.policy,
    noiseBudget: budgeted.budget,
    reviewEventPolicy: result.reviewEventPolicy,
    failureMode: mapping.requestedFailureMode,
    effectiveFailureMode: mapping.effectiveFailureMode,
    summary,
    lifecycleEvents: result.lifecycleEvents,
    review: {
      event: reviewEvent,
      commit_id: result.headSha,
      body,
      comments: budgeted.inline.map(({ comment }) => comment),
    },
    check: {
      name: AGGREGATE_CHECK_NAME,
      head_sha: result.headSha,
      status: 'completed',
      conclusion: mapping.checkConclusion,
      output: {
        title: AGGREGATE_CHECK_NAME,
        summary: summaryBody,
        text: body,
      },
    },
    ...(previewPerAgentChecks
      ? {
          perAgentCheckPreviews: result.workflowState.specialistResults
            .filter((specialist) => specialist.status === 'completed')
            .map((specialist) => ({
              agentId: specialist.agentId,
              headSha: result.headSha,
              executionStatus: 'completed' as const,
            })),
        }
      : {}),
    writes: [],
  };
  parsePublicationOutputs(payload);
  return { payload, postedOnSuccess: fingerprints };
}

/** Caller-asserted history for an offline preview, scoped to one pull request and codec. */
export interface PostedFingerprintHistory {
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly fingerprintIdentity: { readonly algorithm: string; readonly anchorCodec: string };
  readonly fingerprints: readonly string[];
}

function assertPostedFingerprintScope(snapshot: ReviewSnapshot, history: PostedFingerprintHistory) {
  const { algorithm, anchorCodec } = snapshot.fingerprintIdentity ?? {};
  const { tenantId, repository, pullRequestNumber, fingerprintIdentity } = history;
  if (
    typeof algorithm !== 'string' ||
    !algorithm ||
    typeof anchorCodec !== 'string' ||
    !anchorCodec ||
    typeof tenantId !== 'string' ||
    !tenantId ||
    tenantId !== snapshot.tenantId ||
    typeof repository !== 'string' ||
    repository.toLowerCase() !== snapshot.repository.toLowerCase() ||
    pullRequestNumber !== snapshot.pullRequestNumber ||
    fingerprintIdentity?.algorithm !== algorithm ||
    fingerprintIdentity.anchorCodec !== anchorCodec
  )
    throw new Error('invalid posted fingerprint history');
}

function materializePostedFingerprints(
  snapshot: ReviewSnapshot,
  history: PostedFingerprintHistory,
) {
  assertPostedFingerprintScope(snapshot, history);
  const historyFingerprints = history.fingerprints;
  const fingerprints = Array.isArray(historyFingerprints) ? Array.from(historyFingerprints) : null;
  if (
    fingerprints === null ||
    fingerprints.some((fingerprint) => typeof fingerprint !== 'string' || !fingerprint) ||
    snapshot.findings.some(({ fingerprint }) => typeof fingerprint !== 'string' || !fingerprint)
  )
    throw new Error('invalid posted fingerprint history');
  return new Set(fingerprints);
}

/** Plan only: postedOnSuccess is not a receipt and must not be recorded on failure. */
export function planReviewWithPostedFingerprints(
  result: MockReviewResult,
  context: DiffPositionContext | undefined,
  history: PostedFingerprintHistory,
): { readonly payload: DryRunPayload; readonly postedOnSuccess: readonly string[] } {
  const copied = structuredClone({ result, context, history });
  const snapshot = snapshotReviewResult(copied.result);
  return renderSelectedPayload(
    { ...snapshot, reviewEventPolicy: 'comment_only' },
    copied.context,
    false,
    materializePostedFingerprints(snapshot, copied.history),
  );
}

/** Caller must independently authorize and verify this detached CI snapshot. */
export interface PolicyAuditPublicationSnapshot {
  readonly tenantId: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly scope: {
    readonly installationId: number;
    readonly repositoryId: number;
    readonly headSha: string;
  };
  readonly evidence: readonly unknown[];
  readonly complete: boolean;
  readonly additionalCiEvidenceAvailable: boolean;
}

/** Offline preview only: projected evidence never changes the decision or finding level. */
export function renderPolicyAuditDryRun(
  result: MockReviewResult,
  snapshot: PolicyAuditPublicationSnapshot,
  context?: DiffPositionContext,
): DryRunPayload {
  const reviewed = snapshotReviewResult(result);
  const {
    tenantId,
    repository,
    pullRequestNumber,
    scope: { installationId, repositoryId, headSha },
    evidence,
    complete,
    additionalCiEvidenceAvailable,
  } = snapshot;
  if (
    typeof tenantId !== 'string' ||
    tenantId.trim().length === 0 ||
    tenantId !== reviewed.tenantId ||
    typeof repository !== 'string' ||
    repository.trim().length === 0 ||
    repository !== reviewed.repository ||
    pullRequestNumber !== reviewed.pullRequestNumber ||
    headSha !== reviewed.headSha
  )
    throw new Error('PolicyAudit publication scope mismatch');
  const policyFindings = reviewed.findings.filter((finding) => finding.agentId === 'policy-audit');
  if (new Set(reviewed.findings.map((finding) => finding.id)).size !== reviewed.findings.length)
    throw new Error('Duplicate publication finding');
  const assessment = assessPolicyAuditSnapshot({
    scope: { installationId, repositoryId, headSha },
    findings: policyFindings.map(({ id, headSha, evidenceLevel }) => ({
      id,
      headSha,
      evidenceLevel,
    })),
    evidence,
    complete,
    additionalCiEvidenceAvailable,
  });
  const cards = new Map(assessment.findings.map((finding) => [finding.id, finding.card]));
  const { payload } = renderSelectedPayload(reviewed, context, false, undefined, cards);
  const comments = payload.review.comments.map((comment, index) => {
    const id = payload.noiseBudget.inlineFindingIds[index];
    const card = id === undefined ? undefined : cards.get(id);
    return card ? { ...comment, body: `${comment.body}\n\n${card}` } : comment;
  });
  const body = `${payload.review.body}\n### PolicyAudit CI evidence\n\n${assessment.summary}\n`;
  assertReviewBodyWithinLimit(body);
  const rendered: DryRunPayload = {
    ...payload,
    review: { ...payload.review, body, comments },
    check: {
      ...payload.check,
      output: {
        ...payload.check.output,
        text: body,
        summary: `${payload.check.output.summary}; ${assessment.summary}`,
      },
    },
  };
  parsePublicationOutputs(rendered);
  return rendered;
}

/** Compose the v1 COMMENT-only artifact; state-driven events are preview-only. */
export function composeConsolidatedReview(
  result: MockReviewResult,
  context?: DiffPositionContext,
): DryRunPayload {
  return renderDryRunPayload({ ...result, reviewEventPolicy: 'comment_only' }, context);
}

/** Persist the payload under `<directory>/<review-key>.json`; no network is used. */
export function storeDryRunPayload(payload: DryRunPayload, directory: string): string {
  // Validate the actual JSON, including any serialization hooks, before I/O.
  const json = JSON.stringify(payload, null, 2);
  const { summary } = parsePersistablePublicationOutputs(JSON.parse(json));
  mkdirSync(directory, { recursive: true });
  const key = summary.reviewKey.replace(/[^a-zA-Z0-9._-]/g, '-');
  const path = join(directory, `${key}.json`);
  writeFileSync(path, `${json}\n`, 'utf8');
  return path;
}
