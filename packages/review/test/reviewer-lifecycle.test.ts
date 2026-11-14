import { describe, expect, it } from 'vitest';
import {
  MOCK_AGENT,
  MockModelGateway,
  renderDryRunPayload,
  runMockReview,
  type MockGatewayResponse,
} from '../src/index.js';

const headSha = '1'.repeat(40);
const owners = [
  "<i a='password=&quot;'>",
  '<!--password=&quot;-->',
  '![password=&quot;](x)',
  '\\href{password=&quot;}{}',
];

class Gateway extends MockModelGateway {
  constructor(private readonly input: string) {
    super();
  }

  override async complete(): Promise<MockGatewayResponse> {
    return {
      findings: [
        {
          id: 'lifecycle',
          fingerprint: 'lifecycle',
          agentId: MOCK_AGENT.key,
          title: 'lifecycle',
          body: this.input,
          severity: 'blocker',
          evidenceLevel: 'static_tool',
          confidence: 1,
          file: 'src/example.ts',
          line: 1,
          status: 'open',
          headSha,
        },
      ],
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}

describe('generic recognition on the actual publication surface', () => {
  it.each(owners)('protects quoted continuations owned by %s', async (owner) => {
    for (const prefix of ['', 'ghs_' + 'a'.repeat(24)]) {
      for (const gap of ['', ' ', '\t', '\n']) {
        for (const quote of ['&quot;', '"']) {
          const variant = owner.replace('&quot;', quote);
          const input = `before ${prefix}${variant}${gap}FIRSTPART syntheticSecretTail9" SENTINEL`;
          const result = await runMockReview(
            {
              tenantId: 'reviewer',
              repository: 'CompleteTech-Review/sandbox',
              pullRequestNumber: 1088,
              headSha,
              files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
            },
            new Gateway(input),
          );
          const payload = renderDryRunPayload(result);
          expect(payload.review.comments).toHaveLength(1);
          const body = payload.review.comments[0]!.body;
          expect(body).not.toContain('FIRSTPART');
          expect(body).not.toContain('syntheticSecretTail9');
          expect(body).toContain('before');
          expect(body).toContain('SENTINEL');
        }
      }
    }
  });
});
