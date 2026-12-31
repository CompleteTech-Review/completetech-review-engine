import { checkProviderRequest } from '@ctr/core';
import type { ZodType } from 'zod';
import { describe, expect, it } from 'vitest';
import { GOVERNANCE_EVIDENCE_CONTRACTS as contracts } from '../src/rubrics/governance-evidence.js';

const context = 'ctr-shared-pr-context-v1\nπ-資料';
const headSha = 'a'.repeat(40);
const evidence = {
  source: 'model',
  evidenceLevel: 'model_inferred',
  tier: 0,
  summary: 'Assessment from the shared review context.',
};

function domainFinding(agentId: string, findingType: string, extra: object = {}) {
  return {
    id: `${agentId}-1`,
    fingerprint: `${agentId}-fingerprint`,
    agentId,
    title: 'Review finding',
    body: 'A concrete issue is present.',
    severity: 'medium',
    evidenceLevel: 'model_inferred',
    confidence: 0.8,
    file: 'src/example.ts',
    status: 'open',
    headSha,
    findingType,
    evidence,
    ...extra,
  };
}

describe('governance evidence rubric contracts', () => {
  it('keeps rubric references aligned with the three specialist declarations', () => {
    expect(contracts['model-guard'].rubricRef).toEqual({
      key: 'model-guard-review-rubric',
      version: '0.1.0',
    });
    expect(contracts['policy-audit'].rubricRef).toEqual({
      key: 'policy-audit-review-rubric',
      version: '0.1.0',
    });
    expect(contracts['trust-keeper'].rubricRef).toEqual({
      key: 'trust-keeper-review-rubric',
      version: '0.1.0',
    });
  });

  it('compiles each strict wire shape through checkProviderRequest', () => {
    for (const [agent, contract] of Object.entries(contracts)) {
      expect(() =>
        checkProviderRequest(
          'mock',
          { streaming: true, structuredOutput: true },
          {
            model: 'mock',
            messages: [{ role: 'user', content: `${context}${contract.suffix(context)}` }],
            maxOutputTokens: 100,
            structuredOutput: {
              name: `${agent}-findings`,
              schema: contract.fields as ZodType<unknown, unknown>,
            },
          },
          'invoke',
        ),
      ).not.toThrow();
    }
  });

  it('extracts only the TrustKeeper suffix and preserves Unicode context bytes', () => {
    const suffix = contracts['trust-keeper'].suffix(context);
    expect(suffix.startsWith('\n\nTrustKeeper review rubric')).toBe(true);
    expect(`${context}${suffix}`.slice(0, context.length)).toBe(context);
  });

  it('parses and validates extended rows for each agent', () => {
    const model = domainFinding('model-guard', 'prompt-injection');
    const policy = domainFinding('policy-audit', 'missing-notice');
    const trust = {
      ...domainFinding('trust-keeper', 'privacy-leak'),
      evidence: undefined,
      body: 'Personal data is exposed in an API response.',
      recommendation: 'Remove personal data from the response.',
    };
    delete (trust as { evidence?: unknown }).evidence;
    for (const [agent, row] of [
      ['model-guard', model],
      ['policy-audit', policy],
      ['trust-keeper', trust],
    ] as const) {
      expect(contracts[agent].parse([row])).toHaveLength(1);
    }
  });

  it('accepts every declared finding kind at the model inference ceiling', () => {
    for (const findingType of [
      'prompt-injection',
      'unsafe-tool-execution',
      'missing-output-validation',
    ]) {
      expect(() =>
        contracts['model-guard'].parse([domainFinding('model-guard', findingType)]),
      ).not.toThrow();
    }
    for (const findingType of ['license-incompatibility', 'missing-notice', 'policy-violation']) {
      expect(() =>
        contracts['policy-audit'].parse([domainFinding('policy-audit', findingType)]),
      ).not.toThrow();
    }
    for (const findingType of [
      'authorization-bypass',
      'session-weakness',
      'tenant-isolation',
      'privacy-leak',
    ]) {
      const row = {
        ...domainFinding('trust-keeper', findingType),
        recommendation: 'Apply the concrete remediation.',
      };
      delete (row as { evidence?: unknown }).evidence;
      expect(() => contracts['trust-keeper'].parse([row])).not.toThrow();
    }
  });

  it('rejects mismatched nested evidence and evidence above model_inferred', () => {
    const contract = contracts['model-guard'];
    for (const badEvidence of [
      { ...evidence, evidenceLevel: 'static_tool' },
      { ...evidence, source: 'static_tool' },
      { ...evidence, tier: 1 },
    ]) {
      expect(
        contract.fields.safeParse({
          findings: [{ findingType: 'prompt-injection', evidence: badEvidence }],
        }).success,
      ).toBe(false);
    }
    expect(() =>
      contract.parse([
        domainFinding('model-guard', 'prompt-injection', {
          evidence: { ...evidence, evidenceLevel: 'static_tool' },
          evidenceLevel: 'static_tool',
        }),
      ]),
    ).toThrow();
    expect(() =>
      contract.parse([
        domainFinding('model-guard', 'prompt-injection', {
          evidence: { ...evidence, details: { nested: { Decision: 'approved' } } },
        }),
      ]),
    ).toThrow();
  });

  it('does not accept policy claims presented as tool verification', () => {
    expect(
      contracts['policy-audit'].fields.safeParse({
        findings: [
          {
            findingType: 'policy-violation',
            evidence: { ...evidence, source: 'static_tool', evidenceLevel: 'static_tool' },
          },
        ],
      }).success,
    ).toBe(false);
    expect(() =>
      contracts['policy-audit'].parse([
        domainFinding('policy-audit', 'policy-violation', {
          evidence: { ...evidence, source: 'static_tool', evidenceLevel: 'static_tool' },
          evidenceLevel: 'static_tool',
        }),
      ]),
    ).toThrow();
  });

  it('rejects privacy-leak rows crossing into PolicyAudit', () => {
    const privacyLeak = {
      ...domainFinding('trust-keeper', 'privacy-leak'),
      evidence: undefined,
      body: 'Personal data is exposed.',
      recommendation: 'Remove the exposure.',
    };
    delete (privacyLeak as { evidence?: unknown }).evidence;
    expect(() => contracts['policy-audit'].parse([privacyLeak])).toThrow();
    expect(
      contracts['trust-keeper'].fields.safeParse({
        findings: [
          {
            type: 'privacy-leak',
            title: 'Personal data exposure',
            file: 'src/example.ts',
            explanation: 'Personal data appears in an API response.',
            recommendation: 'Remove it from the response.',
            evidenceLevel: 'model_inferred',
          },
        ],
      }).success,
    ).toBe(true);
  });
});
