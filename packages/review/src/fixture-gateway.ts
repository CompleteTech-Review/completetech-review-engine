import { z } from 'zod';
import {
  buildFindingFingerprintV2,
  EvidenceSourceSchema,
  FindingSchema,
  SeveritySchema,
  type Finding,
  type FindingIdentityV2,
  type ProviderAdapter,
  type ProviderRequest,
} from '@ctr/core';
import { MOCK_AGENT } from './mock-agent.js';
import {
  extractAnchors,
  validateAnchorFiles,
  FingerprintAnchorError,
} from './fingerprint-anchor.js';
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
 * subset the provider port accepts. The bridge validates it again at runtime and applies
 * `FindingSchema` range rules when mapping the output.
 */
export const ReviewFindingsSchema = z.object({
  findings: z.array(
    z.object({
      rule: z.string(),
      file: z.string(),
      line: z.number().optional(),
      column: z.number().optional(),
      scope: z.enum(['line', 'file']).optional(),
      discriminator: z.string().optional(),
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
  validateAnchorFiles(files);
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
    // The adapter interface alone cannot establish runtime conformance. Never expose
    // provider-controlled values or validation details in an invalid-output error.
    let owned: unknown[] | undefined;
    let tooMany: boolean;
    try {
      const output = response.output;
      if (output === null || typeof output !== 'object' || Array.isArray(output))
        throw new TypeError();
      const findings = Object.getOwnPropertyDescriptor(output, 'findings');
      if (!findings || !('value' in findings) || !Array.isArray(findings.value))
        throw new TypeError();
      const source = findings.value;
      const length = Object.getOwnPropertyDescriptor(source, 'length')?.value;
      if (!Number.isSafeInteger(length) || length < 0) throw new TypeError();
      tooMany = length > 10000;
      if (!tooMany) {
        owned = [];
        for (let index = 0; index < length; index++) {
          const element = Object.getOwnPropertyDescriptor(source, String(index));
          if (!element || !('value' in element)) throw new TypeError();
          owned.push(element.value);
        }
      }
    } catch {
      throw new TypeError('invalid structured review output');
    }
    if (tooMany) throw new FingerprintAnchorError('RESOURCE_LIMIT');
    let parsed: ReviewFindingSpecs;
    try {
      parsed = ReviewFindingsSchema.parse({ findings: owned });
    } catch {
      throw new TypeError('invalid structured review output');
    }
    if (parsed.findings.length > 10000) throw new FingerprintAnchorError('RESOURCE_LIMIT');
    const specs = parsed.findings;
    const paths = new Set(request.files.map((file) => file.path));
    for (const spec of specs) {
      if (
        !paths.has(spec.file) ||
        !spec.rule ||
        spec.rule.length > 1024 ||
        (spec.discriminator !== undefined &&
          (!spec.discriminator || spec.discriminator.length > 1024))
      )
        throw new FingerprintAnchorError('INVALID_INPUT');
      if (spec.rule === 'tests/missing') {
        if (
          spec.scope === 'line' ||
          spec.column !== undefined ||
          (spec.discriminator !== undefined && spec.discriminator !== 'tests/missing') ||
          (spec.scope === 'file' && spec.line !== undefined) ||
          (spec.scope === undefined && spec.line !== 1)
        )
          throw new FingerprintAnchorError('INVALID_INPUT');
      } else if (spec.scope === 'file') {
        if (spec.line !== undefined || spec.column !== undefined || !spec.discriminator)
          throw new FingerprintAnchorError('INVALID_INPUT');
      } else if (!Number.isSafeInteger(spec.line) || !spec.line || spec.line < 1)
        throw new FingerprintAnchorError('INVALID_INPUT');
    }
    const lineSpecs = specs.filter(
      (spec) => spec.rule !== 'tests/missing' && spec.scope !== 'file',
    );
    const anchors = await extractAnchors(request.files, lineSpecs);
    let index = 0;
    const seen = new Set<string>();
    const findings = specs.map((spec) => {
      const fileLevel = spec.rule === 'tests/missing' || spec.scope === 'file';
      const anchor = fileLevel ? null : anchors[index++];
      if (!fileLevel && !anchor) throw new FingerprintAnchorError('UNANCHORABLE');
      const identity = fileLevel
        ? (['file', spec.rule === 'tests/missing' ? 'tests/missing' : spec.discriminator!] as const)
        : (['source', 'typescript-5.9.3/ast-v1', anchor!.anchor, anchor!.discriminator] as const);
      const finding = toFinding(request.headSha, spec, identity, fileLevel ? undefined : spec.line);
      if (seen.has(finding.fingerprint)) throw new FingerprintAnchorError('UNANCHORABLE');
      seen.add(finding.fingerprint);
      return finding;
    });
    return {
      findings,
      fingerprintIdentity: { algorithm: 'ctr-finding/v2', anchorCodec: 'typescript-5.9.3/ast-v1' },
      usage: { inputTokens: response.usage.inputTokens, outputTokens: response.usage.outputTokens },
    };
  }
}

function toFinding(
  headSha: string,
  spec: ReviewFindingSpecs['findings'][number],
  identity: FindingIdentityV2,
  line: number | undefined,
): Finding {
  const fingerprint = buildFindingFingerprintV2({
    agentId: MOCK_AGENT.key,
    rule: spec.rule,
    file: spec.file,
    identity,
  });
  const parsed = FindingSchema.safeParse({
    id: fingerprint,
    fingerprint,
    agentId: MOCK_AGENT.key,
    title: spec.title,
    body: spec.body,
    severity: spec.severity,
    evidenceLevel: 'model_inferred',
    confidence: spec.confidence,
    file: spec.file,
    ...(line === undefined ? {} : { line }),
    status: 'open',
    headSha,
  });
  if (!parsed.success) throw new TypeError('invalid structured review output');
  return parsed.data;
}
