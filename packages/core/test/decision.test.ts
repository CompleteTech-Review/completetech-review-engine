import { describe, expect, it } from 'vitest';
import {
  computeAgentDecision,
  DEFAULT_BLOCKING_POLICY,
  ModelVoteSchema,
  type Finding,
} from '../src/index.js';

const headSha = 'a'.repeat(40);

const baseFinding: Finding = {
  id: 'f1',
  fingerprint: 'fp1',
  agentId: 'dataguard',
  title: 'Unsafe migration',
  body: 'Dropping a column without a backfill loses data.',
  severity: 'blocker',
  evidenceLevel: 'static_tool',
  confidence: 0.95,
  file: 'db/migrations/0002.sql',
  line: 12,
  status: 'open',
  headSha,
};

describe('agent decision policy function', () => {
  it('blocks a finding that clears the policy floor', () => {
    const decision = computeAgentDecision({
      findings: [baseFinding],
      policy: DEFAULT_BLOCKING_POLICY,
    });
    expect(decision.outcome).toBe('blocking');
    expect(decision.blocking).toBe(true);
    expect(decision.findingEvaluations[0]).toMatchObject({ findingId: 'f1', blocking: true });
  });

  it('never blocks on a model-inferred finding under the default policy', () => {
    const decision = computeAgentDecision({
      findings: [{ ...baseFinding, evidenceLevel: 'model_inferred' }],
    });
    expect(decision.outcome).toBe('non_blocking');
    expect(decision.blocking).toBe(false);
  });

  it('blocks when a required tool failed', () => {
    const decision = computeAgentDecision({
      findings: [],
      mandatoryTools: [{ tool: 'typecheck', status: 'failed' }],
    });
    expect(decision.outcome).toBe('blocking');
    expect(decision.blocking).toBe(true);
    expect(decision.reasons.join(' ')).toContain('typecheck');
  });

  it('marks a required missing or skipped tool incomplete but still blocking', () => {
    for (const status of ['missing', 'skipped'] as const) {
      const decision = computeAgentDecision({
        findings: [],
        mandatoryTools: [{ tool: 'tests', status }],
      });
      expect(decision.outcome).toBe('incomplete');
      expect(decision.blocking).toBe(true);
    }
  });

  it('does not block on an optional tool failure', () => {
    const decision = computeAgentDecision({
      findings: [],
      mandatoryTools: [{ tool: 'lint', required: false, status: 'failed' }],
    });
    expect(decision.outcome).toBe('non_blocking');
    expect(decision.blocking).toBe(false);
    expect(decision.mandatoryTools[0]).toMatchObject({ required: false, blocking: false });
  });

  it('preserves the evidence level on a synthetic vote mapped from the storage shape', () => {
    const row = {
      vote: 'agree',
      severity: 'low',
      evidence_level: 'static_tool',
      confidence: 0.75,
      rationale: 'Synthetic vote fixture',
    } as const;
    const { evidence_level, ...assessment } = row;
    const vote = {
      agentId: 'fixture-agent',
      findingId: 'fixture-finding',
      ...assessment,
      evidenceLevel: evidence_level,
    };

    expect(ModelVoteSchema.parse(vote)).toEqual(vote);
    expect(ModelVoteSchema.safeParse({ ...vote, evidenceLevel: 'unknown' }).success).toBe(false);
    expect(computeAgentDecision({ findings: [], votes: [vote] }).voteSummary).toEqual({
      agree: 1,
      disagree: 0,
      abstain: 0,
      total: 1,
    });
  });

  it('records model votes without letting them decide', () => {
    const findings = [{ ...baseFinding, evidenceLevel: 'model_inferred' as const }];
    const agree = computeAgentDecision({
      findings,
      votes: [{ agentId: 'verifier', findingId: 'f1', vote: 'agree' }],
    });
    const disagree = computeAgentDecision({
      findings,
      votes: [{ agentId: 'verifier', findingId: 'f1', vote: 'disagree' }],
    });
    expect(agree.outcome).toBe('non_blocking');
    expect(disagree.outcome).toBe('non_blocking');
    expect(agree.voteSummary).toEqual({ agree: 1, disagree: 0, abstain: 0, total: 1 });
    expect(disagree.voteSummary).toEqual({ agree: 0, disagree: 1, abstain: 0, total: 1 });
    expect(disagree.voteSummaries).toEqual([
      { findingId: 'f1', agree: 0, disagree: 1, abstain: 0, total: 1 },
    ]);
  });

  it('summarizes votes per finding', () => {
    const second = { ...baseFinding, id: 'f2', fingerprint: 'fp2' };
    const decision = computeAgentDecision({
      findings: [baseFinding, second],
      votes: [
        { agentId: 'a', findingId: 'f1', vote: 'agree' },
        { agentId: 'b', findingId: 'f2', vote: 'disagree' },
        { agentId: 'c', findingId: 'f1', vote: 'disagree' },
      ],
    });
    expect(decision.voteSummaries).toEqual([
      { findingId: 'f1', agree: 1, disagree: 1, abstain: 0, total: 2 },
      { findingId: 'f2', agree: 0, disagree: 1, abstain: 0, total: 1 },
    ]);
  });

  it('merges duplicate fingerprints and keeps every vote', () => {
    const duplicate = {
      ...baseFinding,
      id: 'f2',
      fingerprint: baseFinding.fingerprint,
      severity: 'info' as const,
      evidenceLevel: 'model_inferred' as const,
      confidence: 0.2,
    };
    const forward = computeAgentDecision({
      findings: [baseFinding, duplicate],
      votes: [
        { agentId: 'a', findingId: 'f1', vote: 'agree' },
        { agentId: 'b', findingId: 'f2', vote: 'disagree' },
      ],
    });
    expect(forward.findingEvaluations).toHaveLength(1);
    expect(forward.findingEvaluations[0]).toMatchObject({ findingId: 'f1', blocking: true });
    expect(forward.voteSummary).toEqual({ agree: 1, disagree: 1, abstain: 0, total: 2 });
    expect(forward.voteSummaries).toEqual([
      { findingId: 'f1', agree: 1, disagree: 1, abstain: 0, total: 2 },
    ]);

    const reversed = computeAgentDecision({
      findings: [duplicate, baseFinding],
      votes: [
        { agentId: 'b', findingId: 'f2', vote: 'disagree' },
        { agentId: 'a', findingId: 'f1', vote: 'agree' },
      ],
    });
    expect(reversed).toEqual(forward);
  });

  it('keeps a blocking duplicate when another duplicate has weaker evidence', () => {
    const modelOnly = {
      ...baseFinding,
      id: 'a',
      severity: 'blocker' as const,
      evidenceLevel: 'model_inferred' as const,
      confidence: 0.9,
    };
    const toolVerified = {
      ...baseFinding,
      id: 'b',
      severity: 'high' as const,
      evidenceLevel: 'static_tool' as const,
      confidence: 0.95,
    };
    const decision = computeAgentDecision({
      findings: [modelOnly, toolVerified],
      votes: [{ agentId: 'verifier', findingId: 'a', vote: 'disagree' }],
    });
    expect(decision.findingEvaluations).toHaveLength(1);
    expect(decision.findingEvaluations[0]).toMatchObject({ findingId: 'b', blocking: true });
    expect(decision.outcome).toBe('blocking');
    expect(decision.voteSummaries).toEqual([
      { findingId: 'b', agree: 0, disagree: 1, abstain: 0, total: 1 },
    ]);
  });

  it('keeps dangerous finding IDs as data instead of object keys', () => {
    const dangerous = ['__proto__', 'constructor'] as const;
    const findings = dangerous.map((id) => ({ ...baseFinding, id, fingerprint: id }));
    const decision = computeAgentDecision({
      findings,
      votes: dangerous.map((findingId) => ({
        agentId: 'verifier',
        findingId,
        vote: 'agree' as const,
      })),
    });

    expect(decision.voteSummaries).toHaveLength(2);
    expect(decision.voteSummaries).toEqual(
      expect.arrayContaining([
        { findingId: '__proto__', agree: 1, disagree: 0, abstain: 0, total: 1 },
        { findingId: 'constructor', agree: 1, disagree: 0, abstain: 0, total: 1 },
      ]),
    );
    expect(({} as Record<string, unknown>).agree).toBeUndefined();
    expect(({} as Record<string, unknown>).total).toBeUndefined();
  });

  it('excludes votes for unknown findings from per-finding summaries', () => {
    const decision = computeAgentDecision({
      findings: [baseFinding],
      votes: [{ agentId: 'verifier', findingId: 'missing', vote: 'disagree' }],
    });
    expect(decision.voteSummary).toEqual({ agree: 0, disagree: 1, abstain: 0, total: 1 });
    expect(decision.voteSummaries).toEqual([]);
  });

  it('is deterministic across input order', () => {
    const second = {
      ...baseFinding,
      id: 'f2',
      fingerprint: 'fp2',
      severity: 'high' as const,
    };
    const forward = computeAgentDecision({
      findings: [baseFinding, second],
      mandatoryTools: [
        { tool: 'typecheck', status: 'passed' },
        { tool: 'tests', status: 'failed' },
      ],
    });
    const reversed = computeAgentDecision({
      findings: [second, baseFinding],
      mandatoryTools: [
        { tool: 'tests', status: 'failed' },
        { tool: 'typecheck', status: 'passed' },
      ],
    });
    expect(forward).toEqual(reversed);
  });

  it('does not let disagree votes demote a blocking finding', () => {
    const decision = computeAgentDecision({
      findings: [baseFinding],
      votes: [{ agentId: 'verifier', findingId: 'f1', vote: 'disagree' }],
    });
    expect(decision.outcome).toBe('blocking');
    expect(decision.blocking).toBe(true);
    expect(decision.voteSummary).toEqual({ agree: 0, disagree: 1, abstain: 0, total: 1 });
  });

  it('does not let disagree votes clear a failed required tool', () => {
    const decision = computeAgentDecision({
      findings: [],
      mandatoryTools: [{ tool: 'typecheck', status: 'failed' }],
      votes: [{ agentId: 'verifier', findingId: 'missing', vote: 'disagree' }],
    });
    expect(decision.outcome).toBe('blocking');
    expect(decision.blocking).toBe(true);
  });

  it('rejects a null mandatory-tools payload', () => {
    expect(() => computeAgentDecision({ findings: [], mandatoryTools: null })).toThrow();
  });

  it('never blocks a model_inferred finding even when the policy floor is relaxed', () => {
    const decision = computeAgentDecision({
      findings: [{ ...baseFinding, evidenceLevel: 'model_inferred' }],
      policy: { ...DEFAULT_BLOCKING_POLICY, minimumEvidenceLevel: 'model_inferred' },
    });
    expect(decision.outcome).toBe('non_blocking');
    expect(decision.findingEvaluations[0]?.reason).toContain('below static_tool');
  });

  it('blocks only the three executable evidence levels', () => {
    for (const level of ['static_tool', 'test_reproduced', 'runtime_verified'] as const) {
      const decision = computeAgentDecision({
        findings: [{ ...baseFinding, evidenceLevel: level }],
        policy: { ...DEFAULT_BLOCKING_POLICY, minimumEvidenceLevel: 'model_inferred' },
      });
      expect(decision.outcome).toBe('blocking');
    }
  });

  it('blocks on a failed mandatory tool alongside a model_inferred finding', () => {
    const decision = computeAgentDecision({
      findings: [{ ...baseFinding, evidenceLevel: 'model_inferred' }],
      mandatoryTools: [{ tool: 'typecheck', status: 'failed' }],
      policy: { ...DEFAULT_BLOCKING_POLICY, minimumEvidenceLevel: 'model_inferred' },
    });
    expect(decision.outcome).toBe('blocking');
  });

  it('rejects an unknown top-level decision input key', () => {
    expect(() => computeAgentDecision({ findings: [], mandatoryTool: [] } as never)).toThrow();
  });

  it('lets a blocking finding take precedence over a missing required tool', () => {
    const decision = computeAgentDecision({
      findings: [baseFinding],
      mandatoryTools: [{ tool: 'tests', status: 'missing' }],
    });
    expect(decision.outcome).toBe('blocking');
    expect(decision.blocking).toBe(true);
    expect(decision.reasons.join(' ')).toContain('tests');
    expect(decision.reasons.join(' ')).toContain('blocking policy');
  });

  it('orders findings by codepoint rather than locale', () => {
    const upper = { ...baseFinding, id: 'Z', fingerprint: 'Z' };
    const lower = { ...baseFinding, id: 'a', fingerprint: 'a' };
    const decision = computeAgentDecision({ findings: [lower, upper] });
    expect(decision.findingEvaluations.map((evaluation) => evaluation.findingId)).toEqual([
      'Z',
      'a',
    ]);
  });

  it('records an abstain-only vote summary', () => {
    const decision = computeAgentDecision({
      findings: [baseFinding],
      votes: [{ agentId: 'verifier', findingId: 'f1', vote: 'abstain' }],
    });
    expect(decision.voteSummary).toEqual({ agree: 0, disagree: 0, abstain: 1, total: 1 });
    expect(decision.voteSummaries).toEqual([
      { findingId: 'f1', agree: 0, disagree: 0, abstain: 1, total: 1 },
    ]);
  });
});
