import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mapWorkflowStateToCheck } from '@ctr/core';
import type {
  CheckConclusion,
  EffectiveFailureMode,
  Finding,
  ResolvedPolicy,
  ReviewEvent,
  ReviewEventPolicy,
  ReviewFailureMode,
} from '@ctr/core';
import type { MockReviewResult } from './types.js';

const SEVERITY_RANK = { info: 0, low: 1, medium: 2, high: 3, blocker: 4 } as const;
const EVIDENCE_RANK = {
  model_inferred: 0,
  static_tool: 1,
  test_reproduced: 2,
  runtime_verified: 3,
} as const;

export interface InlineComment {
  readonly path: string;
  readonly line: number;
  readonly body: string;
}

export interface NoiseBudget {
  readonly maxInlineComments: number;
  readonly evaluated: number;
  readonly inlineFindingIds: readonly string[];
  readonly summaryFindingIds: readonly string[];
}

export interface DryRunPayload {
  readonly dryRun: true;
  readonly runId: string;
  readonly headSha: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly policy: ResolvedPolicy;
  readonly noiseBudget: NoiseBudget;
  readonly reviewEventPolicy: ReviewEventPolicy;
  readonly failureMode: ReviewFailureMode;
  readonly effectiveFailureMode: EffectiveFailureMode;
  readonly review: {
    readonly event: ReviewEvent;
    readonly commit_id: string;
    readonly body: string;
    readonly comments: readonly InlineComment[];
  };
  readonly check: {
    readonly name: 'CompleteTech Review';
    readonly head_sha: string;
    readonly status: 'completed';
    readonly conclusion: CheckConclusion;
    readonly output: {
      readonly title: string;
      readonly summary: string;
      readonly text: string;
    };
  };
  readonly writes: readonly never[];
}

interface BudgetedFindings {
  readonly inline: readonly { finding: Finding; comment: InlineComment }[];
  readonly summary: readonly Finding[];
  readonly budget: NoiseBudget;
}

/**
 * Apply the resolved policy thresholds and the inline-comment budget. Findings below
 * the evidence/severity/confidence floor, and findings beyond `maxInlineComments`,
 * stay in the consolidated review/check and dashboard data rather than becoming inline
 * comments.
 */
export function applyNoiseBudget(result: MockReviewResult): BudgetedFindings {
  const { values } = result.policy;
  const eligible = result.findings
    .filter(
      (finding) =>
        EVIDENCE_RANK[finding.evidenceLevel] >= EVIDENCE_RANK[values.minimumEvidenceLevel] &&
        SEVERITY_RANK[finding.severity] >= SEVERITY_RANK[values.minimumSeverity] &&
        finding.confidence >= values.minimumConfidence,
    )
    .sort((left, right) => {
      const severity = SEVERITY_RANK[right.severity] - SEVERITY_RANK[left.severity];
      if (severity !== 0) {
        return severity;
      }
      const confidence = right.confidence - left.confidence;
      return confidence !== 0 ? confidence : left.id.localeCompare(right.id);
    });

  const selected = eligible.slice(0, values.maxInlineComments);
  const selectedIds = new Set(selected.map((finding) => finding.id));
  const inline = selected.map((finding) => ({
    finding,
    comment: {
      path: finding.file,
      line: finding.line ?? 1,
      body: `**${finding.severity.toUpperCase()} · ${finding.evidenceLevel}**\n\n${finding.title}\n\n${finding.body}`,
    },
  }));
  const summary = result.findings.filter((finding) => !selectedIds.has(finding.id));

  return {
    inline,
    summary,
    budget: {
      maxInlineComments: values.maxInlineComments,
      evaluated: result.findings.length,
      inlineFindingIds: selected.map((finding) => finding.id),
      summaryFindingIds: summary.map((finding) => finding.id),
    },
  };
}

function findingRow(finding: Finding): string {
  const location = finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;
  return `| ${finding.severity} | ${finding.evidenceLevel} | \`${location}\` | ${finding.title} |`;
}

function renderReviewBody(result: MockReviewResult, budgeted: BudgetedFindings): string {
  const lines = [
    `## CompleteTech Review — mock run`,
    '',
    `Reviewed \`${result.headSha}\` in ${result.repository}#${result.pullRequestNumber}.`,
    `Run: \`${result.runId}\` · agent \`${result.execution.agent.key}@${result.execution.agent.version}\``,
    `Policy: ${result.policy.layers.map((layer) => `${layer.scope}@${layer.version}`).join(' → ') || 'default'}`,
    '',
    `**Workflow state: ${result.workflowState.state}.**`,
    '',
    `Inline comments: ${budgeted.inline.length}; summary-only: ${budgeted.summary.length}.`,
    '',
  ];

  if (budgeted.inline.length > 0) {
    lines.push(
      '### Inline comments',
      '',
      '| Severity | Evidence | File | Finding |',
      '| --- | --- | --- | --- |',
    );
    lines.push(...budgeted.inline.map(({ finding }) => findingRow(finding)));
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
    lines.push(...budgeted.summary.map((finding) => findingRow(finding)));
  }

  lines.push(
    '',
    '> Dry run: nothing was written to GitHub. Findings below the policy threshold or',
    '> beyond the inline-comment budget remain in this summary and the dashboard.',
  );

  return `${lines.join('\n')}\n`;
}

/**
 * Render the exact review and check payload a publisher would send, without sending
 * it. `writes` is deliberately empty and typed as `never[]` so a dry run cannot claim
 * a write.
 */
export function renderDryRunPayload(result: MockReviewResult): DryRunPayload {
  const budgeted = applyNoiseBudget(result);
  const body = renderReviewBody(result, budgeted);
  const mandatoryAgentAffected =
    result.workflowState.specialistResults.some(
      (specialist) => specialist.required && specialist.status !== 'completed',
    ) || result.decision.mandatoryTools.some((tool) => tool.required && tool.status !== 'passed');
  const mapping = mapWorkflowStateToCheck({
    state: result.workflowState.state,
    failureMode: result.failureMode,
    mandatoryAgentAffected,
  });
  const reviewEvent = result.reviewEventPolicy === 'state_driven' ? mapping.reviewEvent : 'COMMENT';
  const summary = mapping.blocking
    ? `${result.findings.length} finding(s); workflow state ${result.workflowState.state} on ${result.headSha}`
    : `No blocking findings on ${result.headSha}`;

  return {
    dryRun: true,
    runId: result.runId,
    headSha: result.headSha,
    repository: result.repository,
    pullRequestNumber: result.pullRequestNumber,
    policy: result.policy,
    noiseBudget: budgeted.budget,
    reviewEventPolicy: result.reviewEventPolicy,
    failureMode: mapping.requestedFailureMode,
    effectiveFailureMode: mapping.effectiveFailureMode,
    review: {
      event: reviewEvent,
      commit_id: result.headSha,
      body,
      comments: budgeted.inline.map(({ comment }) => comment),
    },
    check: {
      name: 'CompleteTech Review',
      head_sha: result.headSha,
      status: 'completed',
      conclusion: mapping.checkConclusion,
      output: {
        title: 'CompleteTech Review',
        summary,
        text: body,
      },
    },
    writes: [],
  };
}

/** Persist the payload under `<directory>/<head-sha>.json`; no network is used. */
export function storeDryRunPayload(payload: DryRunPayload, directory: string): string {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, `${payload.headSha}.json`);
  writeFileSync(path, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return path;
}
