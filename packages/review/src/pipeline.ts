import { createHash } from 'node:crypto';
import { DEFAULT_POLICY, computeAgentDecision, FindingSchema, resolvePolicy } from '@ctr/core';
import { MOCK_AGENT } from './mock-agent.js';
import { MockModelGateway } from './mock-gateway.js';
import type { MockReviewResult, ReviewInput } from './types.js';

const HEAD_SHA = /^[0-9a-f]{40}$/;

export function buildRunId(input: ReviewInput): string {
  return createHash('sha256')
    .update(
      [input.tenantId, input.repository.toLowerCase(), input.pullRequestNumber, input.headSha].join(
        ':',
      ),
    )
    .digest('hex')
    .slice(0, 32);
}

/**
 * Run the mock agent through the mock gateway and record execution separately from
 * the merge decision. A blocking decision is a successful run, not a failed one.
 */
export async function runMockReview(
  input: ReviewInput,
  gateway: MockModelGateway = new MockModelGateway(),
): Promise<MockReviewResult> {
  if (!HEAD_SHA.test(input.headSha)) {
    throw new Error('headSha must be a 40-character lowercase hex commit SHA');
  }

  const response = await gateway.complete({
    headSha: input.headSha,
    files: input.files,
  });
  const policy = resolvePolicy(
    input.policyLayers ?? [{ scope: 'platform', version: 'builtin-1', values: DEFAULT_POLICY }],
  );
  const findings = response.findings.map((finding) => FindingSchema.parse(finding));
  const decision = computeAgentDecision({
    findings,
    mandatoryTools: input.mandatoryTools ?? [],
    votes: input.votes ?? [],
    policy: policy.values,
  });

  return {
    runId: buildRunId(input),
    tenantId: input.tenantId,
    repository: input.repository,
    pullRequestNumber: input.pullRequestNumber,
    headSha: input.headSha,
    execution: {
      status: 'completed',
      agent: { key: MOCK_AGENT.key, version: MOCK_AGENT.version },
      usage: response.usage,
    },
    findings,
    policy,
    decision: {
      outcome: decision.outcome,
      blocking: decision.blocking,
      reasons: decision.reasons,
      evaluations: decision.findingEvaluations,
      mandatoryTools: decision.mandatoryTools,
      voteSummary: decision.voteSummary,
    },
  };
}
