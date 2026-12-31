import { describe, expect, it } from 'vitest';
import { checkProviderRequest } from '@ctr/core';
import type { z } from 'zod';
import { INFRASTRUCTURE_COST_CONTRACTS } from '../src/rubrics/infrastructure-cost.js';

const headSha = 'a'.repeat(40);
const infraFinding = {
  id: 'infra-1',
  fingerprint: 'infra-fp',
  agentId: 'infra-sentry',
  title: 'Missing memory limit',
  body: 'Set a memory limit for the workload.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'deploy.yaml',
  headSha,
  status: 'open',
  findingType: 'missing-resource-limit',
  evidence: {
    source: 'model',
    evidenceLevel: 'model_inferred',
    tier: 0,
    summary: 'The workload has no memory limit.',
  },
};
const costFinding = {
  id: 'cost-1',
  fingerprint: 'cost-fp',
  agentId: 'cost-wise',
  title: 'Recurring compute expense',
  body: 'Review the configured capacity against observed workload needs.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.75,
  file: 'infra/main.tf',
  headSha,
  status: 'open',
  findingType: 'recurring-expense',
  resource: 'worker pool',
};

describe('infrastructure and cost rubric contracts', () => {
  it('pins rubric references to the specialist declarations', () => {
    expect(INFRASTRUCTURE_COST_CONTRACTS['infra-sentry'].rubricRef).toEqual({
      key: 'infra-sentry-review-rubric',
      version: '0.1.0',
    });
    expect(INFRASTRUCTURE_COST_CONTRACTS['cost-wise'].rubricRef).toEqual({
      key: 'cost-wise-review-rubric',
      version: '0.1.0',
    });
  });

  it('compiles both complete wire schemas through the provider request gate', () => {
    for (const [agentId, contract] of Object.entries(INFRASTRUCTURE_COST_CONTRACTS)) {
      const checked = checkProviderRequest(
        'mock',
        { streaming: true, structuredOutput: true },
        {
          model: 'mock',
          messages: [{ role: 'user', content: 'Review this change.' }],
          structuredOutput: {
            name: `${agentId}-findings`,
            schema: contract.wireSchema as z.ZodType<unknown, unknown>,
          },
        },
        'invoke',
      );
      expect(checked?.name).toBe(`${agentId}-findings`);
    }
  });

  it('keeps the Unicode shared context byte-for-byte at the prompt prefix', () => {
    const context = 'ctr-shared-pr-context-v1\n変更 🚀\n';
    const suffix = INFRASTRUCTURE_COST_CONTRACTS['cost-wise'].suffix(context);
    expect(suffix).not.toContain(context);
    expect(INFRASTRUCTURE_COST_CONTRACTS['infra-sentry'].suffix(context)).not.toContain(context);
    // The contract contributes only a suffix; the stage retains the exact supplied prefix.
    expect(`system\n${context}\n${suffix}`).toContain(`system\n${context}\n`);
    expect(
      `system\n${context}\n${suffix}`.slice('system\n'.length, 'system\n'.length + context.length),
    ).toBe(context);
  });

  it('round trips each finding kind through the wire and strict domain validators', () => {
    const infra = INFRASTRUCTURE_COST_CONTRACTS['infra-sentry'];
    for (const findingType of [
      'misconfiguration',
      'unsafe-default',
      'missing-resource-limit',
      'invalid-manifest',
    ]) {
      const row = { ...infraFinding, findingType };
      expect(infra.wireSchema.parse({ findings: [row] })).toEqual({ findings: [row] });
      expect(infra.parse([row])).toEqual([expect.objectContaining({ findingType })]);
    }

    const cost = INFRASTRUCTURE_COST_CONTRACTS['cost-wise'];
    for (const findingType of ['cost-regression', 'unused-resource', 'recurring-expense']) {
      const row = { ...costFinding, findingType };
      expect(cost.wireSchema.parse({ findings: [row] })).toEqual({ findings: [row] });
      expect(cost.parse([row])).toEqual([expect.objectContaining({ findingType })]);
    }
    expect(infra.parse([])).toEqual([]);
    expect(cost.parse([])).toEqual([]);
  });

  it('requires resource attribution and rejects crossed agent types and malformed rows', () => {
    const infra = INFRASTRUCTURE_COST_CONTRACTS['infra-sentry'];
    const cost = INFRASTRUCTURE_COST_CONTRACTS['cost-wise'];
    expect(
      cost.wireSchema.safeParse({ findings: [{ ...costFinding, resource: undefined }] }).success,
    ).toBe(false);
    expect(() => cost.parse([{ ...costFinding, resource: '  ' }])).toThrow();
    expect(infra.wireSchema.safeParse({ findings: [costFinding] }).success).toBe(false);
    expect(cost.wireSchema.safeParse({ findings: [infraFinding] }).success).toBe(false);
    expect(
      infra.wireSchema.safeParse({
        findings: [{ ...infraFinding, findingType: 'unused-resource' }],
      }).success,
    ).toBe(false);
    expect(
      cost.wireSchema.safeParse({ findings: [{ ...costFinding, findingType: 'invalid-manifest' }] })
        .success,
    ).toBe(false);
    expect(() => infra.parse([{ ...infraFinding, verdict: 'approve' }])).toThrow();
  });

  it('limits InfraSentry evidence to a consistent model summary at tier zero', () => {
    const infra = INFRASTRUCTURE_COST_CONTRACTS['infra-sentry'];
    for (const evidence of [
      { ...infraFinding.evidence, source: 'runtime', evidenceLevel: 'runtime_verified' },
      { ...infraFinding.evidence, evidenceLevel: 'static_tool' },
      { ...infraFinding.evidence, tier: 1 },
      { ...infraFinding.evidence, details: { verdict: 'approve' } },
    ]) {
      expect(() => infra.parse([{ ...infraFinding, evidence }])).toThrow();
    }
    expect(
      infra.wireSchema.safeParse({
        findings: [
          {
            ...infraFinding,
            evidenceLevel: 'runtime_verified',
            evidence: {
              source: 'runtime',
              evidenceLevel: 'runtime_verified',
              tier: 2,
              summary: 'Runtime said healthy.',
            },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it('rejects conflicting nested evidence after wire parsing', () => {
    const infra = INFRASTRUCTURE_COST_CONTRACTS['infra-sentry'];
    const conflict = {
      ...infraFinding,
      evidence: { ...infraFinding.evidence, evidenceLevel: 'static_tool' },
    };
    expect(infra.wireSchema.safeParse({ findings: [conflict] }).success).toBe(false);
    expect(() => infra.parse([conflict])).toThrow();
    expect(() =>
      infra.parse([{ ...infraFinding, evidence: { ...infraFinding.evidence, source: 'test' } }]),
    ).toThrow();
  });
});
