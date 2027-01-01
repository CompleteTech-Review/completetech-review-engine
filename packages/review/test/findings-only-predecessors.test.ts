import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildFindingsOnlyPredecessorContext } from '../src/findings-only-predecessors.js';

const DOMAIN = 'ctr-workflow-turn-context-v1\n';
const headSha = 'a'.repeat(40);
const staleSha = 'b'.repeat(40);
const binding = { tenantId: 'tenant-1', runId: 'run-1', headSha };
const model = { provider: 'provider', model: 'model', modelRevision: 'rev-1' };
const encodedBase = `ctr-shared-pr-context-v1\n${JSON.stringify({ formatVersion: 1, binding })}`;
const base = {
  formatVersion: 1 as const,
  encodedContext: encodedBase,
  byteLength: Buffer.byteLength(encodedBase, 'utf8'),
  contextHash: createHash('sha256').update(encodedBase).digest('hex'),
};

function makeFinding(
  id: string,
  overrides: Partial<{
    fingerprint: string;
    agentId: string;
    title: string;
    body: string;
    severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
    file: string;
    line: number | undefined;
    headSha: string;
  }> = {},
) {
  return {
    id,
    fingerprint: overrides.fingerprint ?? `fp-${id}`,
    agentId: overrides.agentId ?? 'agent-a',
    title: overrides.title ?? `Title ${id}`,
    body: overrides.body ?? `Body ${id}`,
    severity: overrides.severity ?? 'high',
    evidenceLevel: 'model_inferred' as const,
    confidence: 0.8,
    file: overrides.file ?? 'src/index.ts',
    ...(overrides.line !== undefined ? { line: overrides.line } : {}),
    headSha: overrides.headSha ?? headSha,
  };
}

function parsePayload(encodedContext: string) {
  expect(encodedContext.startsWith(DOMAIN)).toBe(true);
  return JSON.parse(encodedContext.slice(DOMAIN.length));
}

describe('findings-only predecessor handoff', () => {
  const turn = { id: 'merge', dependsOn: ['alpha', 'beta', 'gamma'], model };
  const alpha = {
    nodeId: 'alpha',
    binding,
    findings: [makeFinding('f-alpha-1', { agentId: 'alpha-agent' })],
  };
  const beta = {
    nodeId: 'beta',
    binding,
    findings: [
      makeFinding('f-beta-1', { agentId: 'beta-agent' }),
      makeFinding('f-beta-2', { agentId: 'beta-agent' }),
    ],
  };
  const gamma = {
    nodeId: 'gamma',
    binding,
    findings: [makeFinding('f-gamma-1', { agentId: 'gamma-agent' })],
  };

  it('preserves declared dependency order across reordered completions', () => {
    const inOrder = buildFindingsOnlyPredecessorContext({
      binding,
      base,
      turn,
      budgetBytes: 100_000,
      predecessors: [alpha, beta, gamma],
    });
    const reordered = buildFindingsOnlyPredecessorContext({
      binding,
      base,
      turn,
      budgetBytes: 100_000,
      predecessors: [gamma, alpha, beta],
    });

    expect(reordered).toEqual(inOrder);
    const payload = parsePayload(reordered.encodedContext);
    expect(payload.mode).toBe('findings-only');
    expect(payload.base).toBe(encodedBase);
    expect(payload.findings.map((record: { id: string }) => record.id)).toEqual([
      'f-alpha-1',
      'f-beta-1',
      'f-beta-2',
      'f-gamma-1',
    ]);
  });

  it('supports empty completed predecessor batches and zero dependencies', () => {
    const zeroDeps = buildFindingsOnlyPredecessorContext({
      binding,
      base,
      turn: { ...turn, dependsOn: [] },
      budgetBytes: 100_000,
      predecessors: [],
    });
    expect(parsePayload(zeroDeps.encodedContext).findings).toEqual([]);

    const allEmpty = buildFindingsOnlyPredecessorContext({
      binding,
      base,
      turn: { ...turn, dependsOn: ['alpha', 'beta'] },
      budgetBytes: 100_000,
      predecessors: [
        { nodeId: 'beta', binding, findings: [] },
        { nodeId: 'alpha', binding, findings: [] },
      ],
    });
    expect(parsePayload(allEmpty.encodedContext).findings).toEqual([]);

    const mixed = buildFindingsOnlyPredecessorContext({
      binding,
      base,
      turn: { ...turn, dependsOn: ['alpha', 'beta'] },
      budgetBytes: 100_000,
      predecessors: [
        { nodeId: 'beta', binding, findings: [makeFinding('f-b')] },
        { nodeId: 'alpha', binding, findings: [] },
      ],
    });
    expect(parsePayload(mixed.encodedContext).findings.map((r: { id: string }) => r.id)).toEqual([
      'f-b',
    ]);
  });

  it('rejects missing, duplicate, unrelated, and self predecessor batches', () => {
    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn,
        budgetBytes: 100_000,
        predecessors: [alpha, beta],
      }),
    ).toThrow('missing_predecessor');

    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn,
        budgetBytes: 100_000,
        predecessors: [alpha, beta, gamma, alpha],
      }),
    ).toThrow('duplicate_predecessor');

    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn,
        budgetBytes: 100_000,
        predecessors: [alpha, beta, gamma, { nodeId: 'unrelated', binding, findings: [] }],
      }),
    ).toThrow('unexpected_predecessor');

    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn: { ...turn, dependsOn: ['alpha', 'alpha'] },
        budgetBytes: 100_000,
        predecessors: [alpha],
      }),
    ).toThrow('duplicate_dependency');

    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn: { ...turn, dependsOn: ['merge'] },
        budgetBytes: 100_000,
        predecessors: [{ nodeId: 'merge', binding, findings: [] }],
      }),
    ).toThrow('predecessor_mismatch');
  });

  it('rejects stale or mismatched tenant, run, and head bindings on batches and findings', () => {
    for (const badBinding of [
      { ...binding, tenantId: 'other-tenant' },
      { ...binding, runId: 'other-run' },
      { ...binding, headSha: staleSha },
    ]) {
      expect(() =>
        buildFindingsOnlyPredecessorContext({
          binding,
          base,
          turn,
          budgetBytes: 100_000,
          predecessors: [alpha, { ...beta, binding: badBinding }, gamma],
        }),
      ).toThrow('binding_mismatch');
    }

    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn,
        budgetBytes: 100_000,
        predecessors: [
          alpha,
          { ...beta, findings: [makeFinding('f-stale', { headSha: staleSha })] },
          gamma,
        ],
      }),
    ).toThrow('binding_mismatch');
  });

  it('rejects conflicting or duplicate finding identities within and across batches', () => {
    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn: { ...turn, dependsOn: ['alpha', 'beta'] },
        budgetBytes: 100_000,
        predecessors: [
          {
            nodeId: 'alpha',
            binding,
            findings: [makeFinding('shared-id', { body: 'from alpha' })],
          },
          {
            nodeId: 'beta',
            binding,
            findings: [makeFinding('shared-id', { body: 'from beta' })],
          },
        ],
      }),
    ).toThrow('conflicting_finding_identity');

    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn: { ...turn, dependsOn: ['alpha'] },
        budgetBytes: 100_000,
        predecessors: [
          {
            nodeId: 'alpha',
            binding,
            findings: [makeFinding('dup-id'), makeFinding('dup-id')],
          },
        ],
      }),
    ).toThrow('conflicting_finding_identity');
  });

  it('rejects transcript canaries and unknown fields at every level', () => {
    const canary = 'SECRET_TRANSCRIPT_CANARY';

    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn,
        budgetBytes: 100_000,
        predecessors: [alpha, beta, gamma],
        transcript: [{ role: 'assistant', content: canary }],
      }),
    ).toThrow();

    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn,
        budgetBytes: 100_000,
        predecessors: [
          { ...alpha, transcript: [{ role: 'assistant', content: canary }] },
          beta,
          gamma,
        ],
      }),
    ).toThrow();

    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn,
        budgetBytes: 100_000,
        predecessors: [
          {
            ...alpha,
            findings: [{ ...makeFinding('f-canary'), transcript: canary }],
          },
          beta,
          gamma,
        ],
      }),
    ).toThrow();

    const clean = buildFindingsOnlyPredecessorContext({
      binding,
      base,
      turn,
      budgetBytes: 100_000,
      predecessors: [alpha, beta, gamma],
    });
    expect(clean.encodedContext).not.toContain(canary);
    expect(parsePayload(clean.encodedContext)).not.toHaveProperty('transcript');
  });

  it('enforces exact UTF-8 byte limits and rejects overflow without truncation', () => {
    const full = buildFindingsOnlyPredecessorContext({
      binding,
      base,
      turn,
      budgetBytes: 100_000,
      predecessors: [alpha, beta, gamma],
    });

    expect(
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn,
        budgetBytes: full.byteLength,
        predecessors: [alpha, beta, gamma],
      }),
    ).toEqual(full);

    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn,
        budgetBytes: full.byteLength - 1,
        predecessors: [alpha, beta, gamma],
      }),
    ).toThrow('budget_exceeded');
  });

  it('replays deterministically without mutating inputs after restoring state', () => {
    const input = {
      binding: structuredClone(binding),
      base: structuredClone(base),
      turn: structuredClone(turn),
      budgetBytes: 100_000,
      predecessors: structuredClone([gamma, alpha, beta]),
    };
    const snapshot = structuredClone(input);

    const first = buildFindingsOnlyPredecessorContext(input);
    expect(input).toEqual(snapshot);

    // Mutate the caller's copy and confirm restoring produces identical output.
    input.predecessors[0]!.findings[0]!.body = 'mutated body';
    const mutated = buildFindingsOnlyPredecessorContext(input);
    expect(mutated).not.toEqual(first);

    const restored = buildFindingsOnlyPredecessorContext(snapshot);
    expect(restored).toEqual(first);
  });

  it('rejects combined finding sets above the builder maximum', () => {
    const batchA = {
      nodeId: 'alpha',
      binding,
      findings: Array.from({ length: 600 }, (_, i) => makeFinding(`a-${i}`)),
    };
    const batchB = {
      nodeId: 'beta',
      binding,
      findings: Array.from({ length: 401 }, (_, i) => makeFinding(`b-${i}`)),
    };

    expect(() =>
      buildFindingsOnlyPredecessorContext({
        binding,
        base,
        turn: { ...turn, dependsOn: ['alpha', 'beta'] },
        budgetBytes: 8_388_608,
        predecessors: [batchA, batchB],
      }),
    ).toThrow();
  });
});
