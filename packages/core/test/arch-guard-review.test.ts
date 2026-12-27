import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ArchGuardFindingSchema,
  ARCH_GUARD_FINDING_MAX_EVIDENCE,
  API_SHIELD_MAX_EVIDENCE,
  ApiShieldFindingSchema,
  CLEAN_CODE_MAX_EVIDENCE,
  CleanCodeFindingSchema,
  PIPELINE_GUARD_EVIDENCE_CEILINGS,
  PipelineGuardFindingSchema,
  buildCleanCodePrompt,
  buildApiShieldPrompt,
  buildSharedSpecialistPrefix,
  calculateSnapshotReviewUnitsV1,
  computeAgentDecision,
  TEST_PILOT_MAX_EVIDENCE,
  TestPilotFindingSchema,
  testPilotPrompt,
  type ArchGuardFinding,
  type PipelineGuardFinding,
  type ReviewQuoteDiffFile,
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
  it('exposes both ArchGuard and PipelineGuard through the core entry point', () => {
    const archGuard: ArchGuardFinding = ArchGuardFindingSchema.parse(base);
    expect(archGuard.agentId).toBe('arch-guard');
    expect(PIPELINE_GUARD_EVIDENCE_CEILINGS['broken-workflow']).toBe('static_tool');
    const pipelineGuard: PipelineGuardFinding = PipelineGuardFindingSchema.parse({
      id: 'pg-1',
      fingerprint: 'pg-fp',
      agentId: 'pipeline-guard',
      title: 'Broken workflow',
      body: 'Fix invalid workflow syntax.',
      severity: 'high',
      confidence: 0.9,
      file: '.github/workflows/check.yml',
      line: 1,
      headSha: 'a'.repeat(40),
      findingType: 'broken-workflow',
      evidenceLevel: 'static_tool',
    });
    expect(pipelineGuard.agentId).toBe('pipeline-guard');
    expect(PipelineGuardFindingSchema.safeParse(base).success).toBe(false);
  });
  it('exposes both ArchGuard and CleanCode through the core entry point', () => {
    expect(ArchGuardFindingSchema.safeParse(base).success).toBe(true);
    expect(CleanCodeFindingSchema.safeParse(base).success).toBe(false);
    expect(CLEAN_CODE_MAX_EVIDENCE).toBeDefined();
    expect(buildCleanCodePrompt).toBeTypeOf('function');
  });
  it('exports the ArchGuard contract alongside snapshot, APIShield and TestPilot exports', () => {
    const files: ReviewQuoteDiffFile[] = [{ additions: 2, deletions: 1 }];
    expect(calculateSnapshotReviewUnitsV1(files, 2).reviewUnits).toBe(6);
    expect(ArchGuardFindingSchema.safeParse(base).success).toBe(true);
    expect(API_SHIELD_MAX_EVIDENCE).toBeDefined();
    expect(ApiShieldFindingSchema.safeParse({}).success).toBe(false);
    expect(buildApiShieldPrompt).toBeTypeOf('function');
    expect(TEST_PILOT_MAX_EVIDENCE).toBeDefined();
    expect(TestPilotFindingSchema.safeParse({}).success).toBe(false);
    expect(testPilotPrompt).toBeTypeOf('function');
  });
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
  it('composes a self-contained prompt template matching the ArchGuard contract', () => {
    const doc = readFileSync(
      new URL('../../../docs/architecture/archguard-review-rubric.md', import.meta.url),
      'utf8',
    );
    const blocks = [...doc.matchAll(/```text\n([\s\S]*?)\n```/g)];
    expect(blocks).toHaveLength(1);
    const template = blocks[0]?.[1] ?? '';

    const context = 'ctr-shared-pr-context-v1\nexample\n';
    const messages = [
      ...buildSharedSpecialistPrefix(context),
      { role: 'user' as const, content: template },
    ];
    expect(messages[0]?.role).toBe('system');
    expect(messages[1]).toEqual({ role: 'user', content: context });
    expect(messages[2]).toEqual({ role: 'user', content: template });

    const allowedTypes = ArchGuardFindingSchema.shape.architecture.shape.type.options;
    expect([...allowedTypes].sort()).toEqual(Object.keys(ARCH_GUARD_FINDING_MAX_EVIDENCE).sort());
    for (const findingType of allowedTypes) {
      expect(template).toContain(`"${findingType}"`);
    }
    for (const field of Object.keys(ArchGuardFindingSchema.shape.architecture.shape)) {
      expect(template).toContain(`architecture.${field}`);
    }
    expect(template).toContain(`"${ArchGuardFindingSchema.shape.agentId.value}"`);
    expect(template).toContain('model_inferred');
    expect(template).toContain('open');
    expect(template).toContain('do not use "boundary-violation"');
    expect(
      ArchGuardFindingSchema.safeParse({
        ...base,
        architecture: { ...base.architecture, type: 'boundary-violation' },
      }).success,
    ).toBe(false);
  });
});
