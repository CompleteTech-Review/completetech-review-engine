import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BLOCKING_POLICY,
  EVIDENCE_ASSIGNMENT_RULES,
  EvidenceRecordSchema,
  EvidenceSourceSchema,
  evaluateBlocking,
  evidenceLevelMayBlockByDefault,
  evidenceSourceRule,
  FindingSchema,
  assignEvidenceLevel,
  buildFindingFingerprint,
  buildFindingFingerprintV2,
  isTerminalReviewState,
} from '../src/index.js';

const baseFinding = {
  id: 'f1',
  fingerprint: 'abc',
  agentId: 'dataguard',
  title: 'Unsafe migration',
  body: 'Dropping a column without a backfill loses data.',
  severity: 'blocker' as const,
  evidenceLevel: 'static_tool' as const,
  confidence: 0.95,
  file: 'db/migrations/0002.sql',
  line: 12,
  status: 'open' as const,
  headSha: 'a'.repeat(40),
};

describe('finding schema', () => {
  it('accepts a well-formed finding and defaults status to open', () => {
    const parsed = FindingSchema.parse({ ...baseFinding, status: undefined });
    expect(parsed.status).toBe('open');
    expect(parsed.line).toBe(12);
  });

  it('rejects a non-SHA head', () => {
    expect(() => FindingSchema.parse({ ...baseFinding, headSha: 'main' })).toThrow();
  });
});

describe('blocking policy', () => {
  it('blocks a high-severity tool-verified finding by default', () => {
    expect(evaluateBlocking(baseFinding, DEFAULT_BLOCKING_POLICY).blocking).toBe(true);
  });

  it('never blocks a model-inferred finding under the default policy', () => {
    const decision = evaluateBlocking(
      { ...baseFinding, evidenceLevel: 'model_inferred' },
      DEFAULT_BLOCKING_POLICY,
    );
    expect(decision.blocking).toBe(false);
    expect(decision.reason).toContain('evidence');
  });

  it('refuses to relax the evidence floor even when the policy asks for it', () => {
    const decision = evaluateBlocking(
      { ...baseFinding, evidenceLevel: 'model_inferred' },
      { minimumEvidenceLevel: 'model_inferred', minimumSeverity: 'info', minimumConfidence: 0 },
    );
    expect(decision.blocking).toBe(false);
    expect(decision.reason).toContain('static_tool');
  });

  it('honours a stricter configured evidence floor', () => {
    const policy = {
      ...DEFAULT_BLOCKING_POLICY,
      minimumEvidenceLevel: 'runtime_verified',
    } as const;
    expect(evaluateBlocking(baseFinding, policy).blocking).toBe(false);
    expect(
      evaluateBlocking({ ...baseFinding, evidenceLevel: 'runtime_verified' }, policy).blocking,
    ).toBe(true);
  });

  it('does not block below the severity threshold', () => {
    expect(
      evaluateBlocking({ ...baseFinding, severity: 'low' }, DEFAULT_BLOCKING_POLICY).blocking,
    ).toBe(false);
  });

  it('does not block a dismissed finding', () => {
    expect(
      evaluateBlocking({ ...baseFinding, status: 'dismissed' }, DEFAULT_BLOCKING_POLICY).blocking,
    ).toBe(false);
  });
});

describe('fingerprints', () => {
  it('preserves the v1 digest and domain-separates canonical v2 tuples', () => {
    expect(buildFindingFingerprint({ agentId: 'a', rule: 'r', file: 'f.ts', line: 3 })).toBe(
      'a5dbf71b2e3bc49abdae0be6746012f5',
    );
    expect(
      buildFindingFingerprintV2({
        agentId: 'a',
        rule: 'r',
        file: 'f.ts',
        identity: ['file', 'singleton'],
      }),
    ).toBe('ab4ba49a1548170c3a60505dd8a631c8');
    expect(
      buildFindingFingerprintV2({
        agentId: 'a\u0000b',
        rule: 'c',
        file: 'f',
        identity: ['file', 'x'],
      }),
    ).not.toBe(
      buildFindingFingerprintV2({
        agentId: 'a',
        rule: 'b\u0000c',
        file: 'f',
        identity: ['file', 'x'],
      }),
    );
  });

  it('is stable across message and SHA changes', () => {
    const a = buildFindingFingerprint({ agentId: 'a', rule: 'r', file: 'f.ts', line: 3 });
    const b = buildFindingFingerprint({ agentId: 'a', rule: 'r', file: 'f.ts', line: 3 });
    expect(a).toBe(b);
    expect(a).toHaveLength(32);
  });

  it('changes when the anchor changes', () => {
    const a = buildFindingFingerprint({ agentId: 'a', rule: 'r', file: 'f.ts', line: 3 });
    const b = buildFindingFingerprint({ agentId: 'a', rule: 'r', file: 'f.ts', line: 4 });
    expect(a).not.toBe(b);
  });
});

describe('review run states', () => {
  it('identifies terminal states', () => {
    expect(isTerminalReviewState('completed')).toBe(true);
    expect(isTerminalReviewState('running')).toBe(false);
  });
});

describe('evidence levels', () => {
  it('assigns the four evidence levels from their source', () => {
    expect(assignEvidenceLevel('model')).toBe('model_inferred');
    expect(assignEvidenceLevel('static_tool')).toBe('static_tool');
    expect(assignEvidenceLevel('test')).toBe('test_reproduced');
    expect(assignEvidenceLevel('runtime')).toBe('runtime_verified');
  });
});

describe('evidence assignment rules', () => {
  it('maps every source through the rule table', () => {
    expect(EVIDENCE_ASSIGNMENT_RULES).toHaveLength(4);
    expect(EVIDENCE_ASSIGNMENT_RULES.map((rule) => rule.source).sort()).toEqual(
      [...EvidenceSourceSchema.options].sort(),
    );
    for (const rule of EVIDENCE_ASSIGNMENT_RULES) {
      expect(Object.isFrozen(rule)).toBe(true);
      expect(assignEvidenceLevel(rule.source)).toBe(rule.evidenceLevel);
      expect(evidenceSourceRule(rule.source)).toEqual(rule);
    }
    expect(Object.isFrozen(EVIDENCE_ASSIGNMENT_RULES)).toBe(true);
  });

  it('cannot be mutated through the exported rule table', () => {
    const rule = EVIDENCE_ASSIGNMENT_RULES[0] as unknown as Record<string, unknown>;
    expect(Reflect.set(rule, 'evidenceLevel', 'runtime_verified')).toBe(false);
    expect(rule.evidenceLevel).toBe('model_inferred');
  });

  it('rejects an unknown source at runtime', () => {
    expect(() => assignEvidenceLevel('manual_entry')).toThrow();
    expect(() => evidenceSourceRule('manual_entry')).toThrow();
    expect(() => evidenceLevelMayBlockByDefault('tool_verified')).toThrow();
  });

  it('accepts a matching evidence record and rejects a mismatched level', () => {
    const record = {
      source: 'test' as const,
      evidenceLevel: 'test_reproduced' as const,
      tier: 1,
      summary: 'A failing test reproduced the issue.',
    };
    expect(EvidenceRecordSchema.parse(record)).toMatchObject(record);
    expect(() =>
      EvidenceRecordSchema.parse({ ...record, evidenceLevel: 'model_inferred' }),
    ).toThrow();
    expect(() => EvidenceRecordSchema.parse({ ...record, tier: 3 })).toThrow();
    expect(() => EvidenceRecordSchema.parse({ ...record, summary: '' })).toThrow();
    expect(() => EvidenceRecordSchema.parse({ ...record, summary: '   ' })).toThrow();
    expect(EvidenceRecordSchema.parse({ ...record, summary: '  spaced  ' }).summary).toBe('spaced');
  });

  it('keeps the default blocking floor aligned with the rule table', () => {
    for (const rule of EVIDENCE_ASSIGNMENT_RULES) {
      const decision = evaluateBlocking(
        { ...baseFinding, evidenceLevel: rule.evidenceLevel },
        DEFAULT_BLOCKING_POLICY,
      );
      expect(decision.blocking).toBe(rule.mayBlockByDefault);
    }
  });
});
