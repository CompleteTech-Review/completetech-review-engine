import { describe, expect, it } from 'vitest';
import {
  COST_WISE_MAX_EVIDENCE,
  CostWiseFindingSchema,
  buildCostWisePrompt,
  buildSharedSpecialistPrefix,
  computeAgentDecision,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'cost-wise',
  title: 'Higher instance cost',
  body: 'Consider a smaller instance after measuring workload requirements.',
  severity: 'high',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'infra/main.tf',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'cost-regression',
  resource: 'compute instance',
};

describe('CostWise review contract', () => {
  it('accepts each actionable output and states its independently supported ceiling', () => {
    expect(COST_WISE_MAX_EVIDENCE).toEqual({
      'cost-regression': 'runtime_verified',
      'unused-resource': 'runtime_verified',
      'recurring-expense': 'runtime_verified',
    });
    for (const findingType of Object.keys(COST_WISE_MAX_EVIDENCE)) {
      expect(CostWiseFindingSchema.parse({ ...finding, findingType }).findingType).toBe(
        findingType,
      );
    }
  });
  it('rejects untrusted evidence, verdicts, decisions and invalid extensions', () => {
    for (const extra of [
      { findingType: 'other' },
      { resource: ' ' },
      { agentId: 'other' },
      { status: 'resolved' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { verdict: 'approve' },
      { decision: 'blocking' },
    ])
      expect(CostWiseFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
    const parsed = CostWiseFindingSchema.parse(finding);
    expect(computeAgentDecision({ findings: [parsed] }).outcome).toBe('non_blocking');
    expect(() => computeAgentDecision({ findings: [parsed], verdict: 'block' })).toThrow();
  });
  it('preserves the shared context prefix and names every review area', () => {
    const context = 'ctr-shared-pr-context-v1\nexample\n';
    const messages = buildCostWisePrompt(context);
    expect(messages.slice(0, 2)).toEqual(buildSharedSpecialistPrefix(context));
    for (const area of [
      'cloud resources',
      'compute',
      'storage',
      'bandwidth',
      'sizing',
      'inference spend',
    ])
      expect(messages[2].content).toContain(area);
    expect(() => buildCostWisePrompt('unbound')).toThrow();
  });
});
