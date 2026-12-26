import { describe, expect, it } from 'vitest';
import {
  ArchGuardFindingSchema,
  ARCH_GUARD_FINDING_MAX_EVIDENCE,
  computeAgentDecision,
} from '../src/index.js';

const base = {
  id: 'f1',
  fingerprint: 'fp',
  agentId: 'arch-guard',
  title: 'Boundary',
  body: 'Move the import.',
  severity: 'medium',
  evidenceLevel: 'model_inferred',
  confidence: 0.8,
  file: 'src/a.ts',
  status: 'open',
  headSha: 'a'.repeat(40),
  architecture: {
    type: 'dependency-violation',
    affectedComponents: ['a', 'b'],
    recommendation: 'Use the public interface.',
  },
};

describe('ArchGuard finding contract', () => {
  it('accepts each mapped type at its ceiling and rejects stronger evidence', () => {
    for (const [type, max] of Object.entries(ARCH_GUARD_FINDING_MAX_EVIDENCE)) {
      const finding = { ...base, evidenceLevel: max, architecture: { ...base.architecture, type } };
      expect(ArchGuardFindingSchema.safeParse(finding).success).toBe(true);
      expect(
        ArchGuardFindingSchema.safeParse({ ...finding, evidenceLevel: 'runtime_verified' }).success,
      ).toBe(false);
    }
  });
  it('rejects unknown types, empty details, wrong attribution, and free-text verdicts', () => {
    expect(
      ArchGuardFindingSchema.safeParse({
        ...base,
        architecture: { ...base.architecture, type: 'other' },
      }).success,
    ).toBe(false);
    expect(
      ArchGuardFindingSchema.safeParse({
        ...base,
        architecture: { ...base.architecture, affectedComponents: [] },
      }).success,
    ).toBe(false);
    expect(ArchGuardFindingSchema.safeParse({ ...base, agentId: 'other' }).success).toBe(false);
    expect(ArchGuardFindingSchema.safeParse({ ...base, verdict: 'approve' }).success).toBe(false);
    expect(() => computeAgentDecision({ findings: [], verdict: 'approve' })).toThrow();
    expect(computeAgentDecision({ findings: [ArchGuardFindingSchema.parse(base)] }).outcome).toBe(
      'non_blocking',
    );
  });
});
