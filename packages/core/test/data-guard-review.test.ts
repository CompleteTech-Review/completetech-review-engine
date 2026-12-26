import { describe, expect, it } from 'vitest';
import {
  DataGuardFindingSchema,
  DATA_GUARD_MAX_EVIDENCE,
  buildDataGuardPrompt,
  computeAgentDecision,
} from '../src/index.js';

const finding = {
  id: 'id',
  fingerprint: 'fingerprint',
  agentId: 'data-guard',
  title: 'Missing constraint',
  body: 'Duplicate rows can violate the invariant.',
  severity: 'high',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'db/schema.sql',
  status: 'open',
  headSha: 'a'.repeat(40),
  findingType: 'missing-constraint',
  recommendation: 'Add a unique constraint.',
};

describe('DataGuard review contract', () => {
  it('accepts all documented output types as advisory findings', () => {
    expect(Object.keys(DATA_GUARD_MAX_EVIDENCE)).toEqual([
      'unsafe-migration',
      'missing-constraint',
      'query-defect',
      'rollback-concern',
    ]);
    for (const findingType of Object.keys(DATA_GUARD_MAX_EVIDENCE)) {
      const parsed = DataGuardFindingSchema.parse({ ...finding, findingType });
      expect(computeAgentDecision({ findings: [parsed] }).outcome).toBe('non_blocking');
    }
  });
  it('rejects unsupported evidence, verdicts, decisions and malformed extensions', () => {
    for (const extra of [
      { findingType: 'other' },
      { evidenceLevel: 'static_tool' },
      { evidenceLevel: 'test_reproduced' },
      { evidenceLevel: 'runtime_verified' },
      { agentId: 'other' },
      { status: 'resolved' },
      { verdict: 'approve' },
      { decision: 'blocking' },
      { recommendation: ' ' },
    ])
      expect(DataGuardFindingSchema.safeParse({ ...finding, ...extra }).success).toBe(false);
  });
  it('keeps the exact shared context before the rubric', () => {
    const context = 'ctr-shared-pr-context-v1\n{"diff":"example"}';
    const messages = buildDataGuardPrompt(context);
    expect(messages[0]).toEqual({ role: 'user', content: context });
    for (const term of ['SQL', 'migrations', 'schema', 'constraints', 'transactions', 'indexes'])
      expect(messages[1].content).toContain(term);
    expect(() => buildDataGuardPrompt('unbound')).toThrow();
  });
});
