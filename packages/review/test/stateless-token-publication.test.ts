import { describe, expect, it } from 'vitest';
import {
  MOCK_AGENT,
  MockModelGateway,
  renderDryRunPayload,
  runMockReview,
  type MockGatewayResponse,
} from '../src/index.js';

const headSha = '1'.repeat(40);
const token = 'ghs_123_' + 'a'.repeat(180) + '.' + 'b'.repeat(180) + '.' + 'c'.repeat(150) + '-_';
// A shorter synthetic opaque shape fits the finding schema's 200-character title
// limit; the actual-length 520-character example is exercised in the finding body.
const titleToken = 'ghs_123_' + 'a'.repeat(20) + '.' + 'b'.repeat(20) + '.' + 'c'.repeat(20);

class TokenFindingGateway extends MockModelGateway {
  constructor(
    private readonly untrustedText: string,
    private readonly untrustedTitle: string,
  ) {
    super();
  }

  override async complete(): Promise<MockGatewayResponse> {
    return {
      findings: [
        {
          id: 'stateless-token-finding',
          fingerprint: 'stateless-token-finding',
          agentId: MOCK_AGENT.key,
          title: `Sensitive diagnostic ${this.untrustedTitle}`,
          body: `evidence ${this.untrustedText} retained context`,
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

describe('stateless installation tokens on actual publication surfaces', () => {
  it.each([
    ['raw', token, titleToken],
    [
      'Markdown escaped',
      token.replaceAll('_', '\\_').replaceAll('.', '\\.'),
      titleToken.replaceAll('_', '\\_').replaceAll('.', '\\.'),
    ],
    [
      'entity encoded',
      token.replaceAll('_', '&#95;').replaceAll('.', '&#46;'),
      titleToken.replaceAll('_', '&#95;').replaceAll('.', '&#46;'),
    ],
  ])(
    'redacts the complete %s token from review, check and inline bodies',
    async (_shape, text, title) => {
      const result = await runMockReview(
        {
          tenantId: 'tenant-token-regression',
          repository: 'CompleteTech-Review/sandbox',
          pullRequestNumber: 1088,
          headSha,
          files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
        },
        new TokenFindingGateway(text, title),
      );
      const payload = renderDryRunPayload(result);
      // Non-vacuity: the same actual finding reaches all three publisher surfaces.
      expect(payload.review.comments).toHaveLength(1);
      expect(payload.check.output.text).toBe(payload.review.body);
      for (const body of [
        payload.review.body,
        payload.check.output.text,
        payload.review.comments[0]!.body,
      ]) {
        expect(body).toContain('REDACTED');
        expect(body).toContain('Sensitive diagnostic');
        expect(body).not.toContain('ghs');
        expect(body).not.toMatch(/a{20}|b{20}|c{20}/);
      }
      expect(payload.review.comments[0]!.body).toContain('retained context');
    },
  );
});
