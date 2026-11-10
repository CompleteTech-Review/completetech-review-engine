import {
  assignEvidenceLevel,
  buildFindingFingerprintV2,
  FindingSchema,
  type EvidenceSource,
  type Finding,
  type FindingIdentityV2,
} from '@ctr/core';
import { MOCK_AGENT } from './mock-agent.js';
import {
  extractAnchors,
  validateAnchorFiles,
  FingerprintAnchorError,
} from './fingerprint-anchor.js';
import type { ReviewFile } from './types.js';

export interface MockGatewayRequest {
  readonly headSha: string;
  readonly files: readonly ReviewFile[];
}

export interface MockGatewayResponse {
  readonly findings: readonly Finding[];
  readonly fingerprintIdentity?: { readonly algorithm: string; readonly anchorCodec: string };
  readonly usage: {
    readonly inputTokens: number;
    readonly outputTokens: number;
  };
}

/**
 * The only gateway surface the pipeline uses. The heuristic `MockModelGateway` and the
 * prompt-fixture bridge in `fixture-gateway.ts` both implement it, so the caller picks
 * one explicitly.
 */
export interface ReviewModelGateway {
  complete(request: MockGatewayRequest): Promise<MockGatewayResponse>;
}

/**
 * Deterministic stand-in for the model gateway.
 *
 * It performs two cheap checks that a real specialist could perform, so the rest of
 * the pipeline exercises the same shapes as production: a static-tool blocker for
 * `eval(` and a model-inferred test-coverage note. Levels are derived from the
 * evidence source through the core assignment rule. No network is used.
 */
export class MockModelGateway implements ReviewModelGateway {
  async complete(request: MockGatewayRequest): Promise<MockGatewayResponse> {
    const findings: Finding[] = [];
    validateAnchorFiles(request.files);
    const sources = request.files.filter((file) => /\.[jt]s$/.test(file.path));
    if (sources.length !== request.files.length) throw new FingerprintAnchorError('UNANCHORABLE');
    const anchors = await extractAnchors(
      sources,
      sources.map((file) => ({ file: file.path, rule: 'security/no-eval' })),
      true,
    );
    const byPath = new Map(sources.map((file, index) => [file.path, anchors[index]]));

    for (const file of request.files) {
      const anchor = byPath.get(file.path);
      if (anchor) {
        findings.push(
          this.finding(request.headSha, file, {
            rule: 'security/no-eval',
            title: 'Avoid eval() on untrusted input',
            body: '`eval()` executes arbitrary code. Parse or validate the input instead.',
            severity: 'blocker',
            source: 'static_tool',
            confidence: 0.99,
            line: anchor.line,
            identity: ['source', 'typescript-5.9.3/ast-v1', anchor.anchor, anchor.discriminator],
          }),
        );
      }

      if (
        file.path.endsWith('.ts') &&
        !file.path.endsWith('.d.ts') &&
        !file.path.endsWith('.test.ts')
      ) {
        const testPath = file.path.replace(/\.ts$/, '.test.ts');
        if (!request.files.some((candidate) => candidate.path === testPath)) {
          findings.push(
            this.finding(request.headSha, file, {
              rule: 'tests/missing',
              title: 'Changed source file has no adjacent test',
              body: `No \`${testPath}\` was included in this change. Add a test or explain why it is not needed.`,
              severity: 'medium',
              source: 'model',
              confidence: 0.6,
              identity: ['file', 'tests/missing'],
            }),
          );
        }
      }
    }

    return {
      findings: findings.map((finding) => FindingSchema.parse(finding)),
      fingerprintIdentity: { algorithm: 'ctr-finding/v2', anchorCodec: 'typescript-5.9.3/ast-v1' },
      usage: {
        inputTokens: Math.ceil(
          request.files.reduce((total, file) => total + file.content.length, 0) / 4,
        ),
        outputTokens: findings.length * 24,
      },
    };
  }

  private finding(
    headSha: string,
    file: ReviewFile,
    details: {
      rule: string;
      title: string;
      body: string;
      severity: Finding['severity'];
      source: EvidenceSource;
      confidence: number;
      line?: number;
      identity: FindingIdentityV2;
    },
  ): Finding {
    const fingerprint = buildFindingFingerprintV2({
      agentId: MOCK_AGENT.key,
      rule: details.rule,
      file: file.path,
      identity: details.identity,
    });
    return {
      id: fingerprint,
      fingerprint,
      agentId: MOCK_AGENT.key,
      title: details.title,
      body: details.body,
      severity: details.severity,
      evidenceLevel: assignEvidenceLevel(details.source),
      confidence: details.confidence,
      file: file.path,
      ...(details.line === undefined ? {} : { line: details.line }),
      status: 'open',
      headSha,
    };
  }
}
