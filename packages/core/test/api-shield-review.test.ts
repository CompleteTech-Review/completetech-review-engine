import { describe, expect, it } from 'vitest';
import {
  API_SHIELD_MAX_EVIDENCE,
  ApiShieldFindingSchema,
  buildApiShieldPrompt,
  calculateSnapshotReviewUnitsV1,
  computeAgentDecision,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'api-shield',
  title: 'Invalid input accepted',
  body: 'Reject an invalid page size.',
  severity: 'high',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/api.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'validation-failure',
  endpoint: 'GET /items',
};

describe('APIShield review contract', () => {
  it('exports APIShield and snapshot review quotes together', () => {
    expect(calculateSnapshotReviewUnitsV1([{ additions: 2, deletions: 1 }], 2).reviewUnits).toBe(6);
    expect(ApiShieldFindingSchema.safeParse(finding).success).toBe(true);
  });
  it('accepts every defined type with model evidence and publishes each ceiling', () => {
    expect(API_SHIELD_MAX_EVIDENCE).toEqual({
      'contract-defect': 'runtime_verified',
      'response-inconsistency': 'runtime_verified',
      'validation-failure': 'runtime_verified',
      'api-design-improvement': 'runtime_verified',
    });
    for (const findingType of Object.keys(API_SHIELD_MAX_EVIDENCE)) {
      expect(ApiShieldFindingSchema.safeParse({ ...finding, findingType }).success).toBe(true);
    }
  });
  it('rejects unsupported types, evidence, identity, status, fields and verdicts', () => {
    for (const extra of [
      { findingType: 'other' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { agentId: 'other' },
      { status: 'resolved' },
      { endpoint: ' ' },
      { verdict: 'approve' },
      { decision: 'blocking' },
    ])
      expect(ApiShieldFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
  });
  it('does not turn the model finding or free-text verdict into a decision', () => {
    const parsed = ApiShieldFindingSchema.parse(finding);
    expect(computeAgentDecision({ findings: [parsed] }).outcome).toBe('non_blocking');
    expect(() => computeAgentDecision({ findings: [parsed], verdict: 'block' })).toThrow();
  });
  it('keeps the exact shared context as the prefix before all specialist instructions', () => {
    const context = 'ctr-shared-pr-context-v1\nexample\n';
    const messages = buildApiShieldPrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    for (const scope of [
      'endpoints',
      'middleware',
      'schemas',
      'validation',
      'pagination',
      'idempotency',
    ])
      expect(messages[1].content).toContain(scope);
    expect(() => buildApiShieldPrompt('unbound')).toThrow();
  });
});
