import { z } from 'zod';
import {
  assignEvidenceLevel,
  buildFindingFingerprint,
  EvidenceSourceSchema,
  FindingSchema,
  SeveritySchema,
  type Finding,
  type ProviderAdapter,
  type ProviderRequest,
} from '@ctr/core';
import { MOCK_AGENT } from './mock-agent.js';
import type {
  MockGatewayRequest,
  MockGatewayResponse,
  ReviewModelGateway,
} from './mock-gateway.js';
import type { ReviewFile } from './types.js';

/**
 * Explicit bridge from a provider adapter to the review pipeline.
 *
 * `FixtureReviewGateway` sends the review as a provider request and maps the returned
 * structured findings into the same `Finding` shape the heuristic gateway produces. It
 * is opt-in. `runMockReview` still defaults to `MockModelGateway`, which uses no
 * fixtures. Pass this gateway explicitly to run the review from a prompt-keyed fixture
 * set.
 *
 * A caller who wants fixtures for a review builds the key with
 * `promptFixtureKey(buildReviewRequest(files))`. The prompt depends only on the file
 * paths and contents, not on the head SHA. The same files therefore reuse one fixture
 * across commits.
 */

/** Model alias for the review prompt. It is part of the prompt identity. */
export const REVIEW_PROMPT_MODEL = 'mock-review';

/** Structured output name for the review. It is part of the prompt identity. */
export const REVIEW_FINDINGS_NAME = 'review_findings';

const REVIEW_SYSTEM_PROMPT =
  'Review the files of one pull request. Reply with JSON listing each finding.';

/**
 * The declarative findings shape a fixture must return. It uses only the schema
 * subset the provider port accepts, so no checks run on the model output. Range rules
 * such as the confidence bounds are enforced by `FindingSchema` when the bridge maps
 * the output.
 */
export const ReviewFindingsSchema = z.object({
  findings: z.array(
    z.object({
      rule: z.string(),
      file: z.string(),
      line: z.number(),
      title: z.string(),
      body: z.string(),
      severity: SeveritySchema,
      source: EvidenceSourceSchema,
      confidence: z.number(),
    }),
  ),
});
export type ReviewFindingSpecs = z.infer<typeof ReviewFindingsSchema>;

/**
 * Build the provider request for a review of these files. The user message is the JSON
 * array of `{ path, content }`, so file boundaries are unambiguous.
 */
export function buildReviewRequest(
  files: readonly ReviewFile[],
): ProviderRequest<ReviewFindingSpecs> {
  return {
    model: REVIEW_PROMPT_MODEL,
    messages: [
      { role: 'system', content: REVIEW_SYSTEM_PROMPT },
      {
        role: 'user',
        content: JSON.stringify(files.map((file) => ({ path: file.path, content: file.content }))),
      },
    ],
    structuredOutput: { name: REVIEW_FINDINGS_NAME, schema: ReviewFindingsSchema },
  };
}

export class FixtureReviewGateway implements ReviewModelGateway {
  constructor(private readonly adapter: ProviderAdapter) {}

  async complete(request: MockGatewayRequest): Promise<MockGatewayResponse> {
    const response = await this.adapter.invoke(buildReviewRequest(request.files));
    if (response.output === undefined) {
      throw new TypeError('structured review output was not returned');
    }
    return {
      findings: response.output.findings.map((spec) => toFinding(request.headSha, spec)),
      usage: {
        inputTokens: response.usage.inputTokens,
        outputTokens: response.usage.outputTokens,
      },
    };
  }
}

function toFinding(headSha: string, spec: ReviewFindingSpecs['findings'][number]): Finding {
  const fingerprint = buildFindingFingerprint({
    agentId: MOCK_AGENT.key,
    rule: spec.rule,
    file: spec.file,
    line: spec.line,
  });
  return FindingSchema.parse({
    id: fingerprint,
    fingerprint,
    agentId: MOCK_AGENT.key,
    title: spec.title,
    body: spec.body,
    severity: spec.severity,
    evidenceLevel: assignEvidenceLevel(spec.source),
    confidence: spec.confidence,
    file: spec.file,
    line: spec.line,
    status: 'open',
    headSha,
  });
}
