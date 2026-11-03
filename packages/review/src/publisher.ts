import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ResolvedPolicy } from '@ctr/core';
import type { MockReviewResult } from './types.js';

export interface DryRunPayload {
  readonly dryRun: true;
  readonly runId: string;
  readonly headSha: string;
  readonly repository: string;
  readonly pullRequestNumber: number;
  readonly policy: ResolvedPolicy;
  readonly review: {
    readonly event: 'COMMENT';
    readonly commit_id: string;
    readonly body: string;
  };
  readonly check: {
    readonly name: 'CompleteTech Review';
    readonly head_sha: string;
    readonly status: 'completed';
    readonly conclusion: 'success' | 'failure';
    readonly output: {
      readonly title: string;
      readonly summary: string;
      readonly text: string;
    };
  };
  readonly writes: readonly never[];
}

function renderReviewBody(result: MockReviewResult): string {
  const lines = [
    `## CompleteTech Review — mock run`,
    '',
    `Reviewed \`${result.headSha}\` in ${result.repository}#${result.pullRequestNumber}.`,
    `Run: \`${result.runId}\` · agent \`${result.execution.agent.key}@${result.execution.agent.version}\``,
    `Policy: ${result.policy.layers.map((layer) => `${layer.scope}@${layer.version}`).join(' → ') || 'default'}`,
    '',
    result.decision.blocking
      ? '**Decision: blocking findings found.**'
      : '**Decision: no blocking findings.**',
    '',
    '| Severity | Evidence | File | Finding |',
    '| --- | --- | --- | --- |',
  ];

  for (const finding of result.findings) {
    const location = finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`;
    lines.push(
      `| ${finding.severity} | ${finding.evidenceLevel} | \`${location}\` | ${finding.title} |`,
    );
  }

  if (result.findings.length === 0) {
    lines.push('| — | — | — | No findings. |');
  }

  lines.push(
    '',
    '> Dry run: nothing was written to GitHub. Model-inferred findings are advisory',
    '> unless the organization policy lowers the evidence floor.',
  );

  return `${lines.join('\n')}\n`;
}

/**
 * Render the exact review and check payload a publisher would send, without sending
 * it. `writes` is deliberately empty and typed as `never[]` so a dry run cannot claim
 * a write.
 */
export function renderDryRunPayload(result: MockReviewResult): DryRunPayload {
  const body = renderReviewBody(result);
  const conclusion = result.decision.blocking ? 'failure' : 'success';
  const summary = result.decision.blocking
    ? `${result.findings.length} finding(s); blocking decision on ${result.headSha}`
    : `No blocking findings on ${result.headSha}`;

  return {
    dryRun: true,
    runId: result.runId,
    headSha: result.headSha,
    repository: result.repository,
    pullRequestNumber: result.pullRequestNumber,
    policy: result.policy,
    review: {
      event: 'COMMENT',
      commit_id: result.headSha,
      body,
    },
    check: {
      name: 'CompleteTech Review',
      head_sha: result.headSha,
      status: 'completed',
      conclusion,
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
