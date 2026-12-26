import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildWorkflowTurnContext } from '../src/workflow-turn-context.js';

const headSha = 'a'.repeat(40);
const binding = { tenantId: 'tenant', runId: 'run', headSha };
const model = { provider: 'provider', model: 'model', modelRevision: 'revision' };
const encodedContext = `ctr-shared-pr-context-v1\n${JSON.stringify({ formatVersion: 1, binding })}`;
const base = {
  formatVersion: 1 as const,
  encodedContext,
  byteLength: Buffer.byteLength(encodedContext),
  contextHash: createHash('sha256').update(encodedContext).digest('hex'),
};
const turn = { id: 'next', dependsOn: ['previous'], model };
const prior = {
  binding,
  turnId: 'previous',
  model,
  transcript: [{ role: 'assistant' as const, content: 'private history' }],
};
const finding = {
  id: 'finding',
  fingerprint: 'fp',
  agentId: 'agent',
  title: 'title',
  body: 'body',
  severity: 'high' as const,
  evidenceLevel: 'model_inferred' as const,
  confidence: 0.5,
  file: 'src/a.ts',
  headSha,
};
const request = { binding, base, turn, budgetBytes: 100_000 };

describe('workflow turn context', () => {
  it('makes fresh context from the base alone and rejects supplied prior material', () => {
    const fresh = buildWorkflowTurnContext({ ...request, mode: 'fresh' });
    expect(
      JSON.parse(fresh.encodedContext.slice('ctr-workflow-turn-context-v1\n'.length)).base,
    ).toBe(encodedContext);
    expect(fresh.encodedContext).not.toContain('private history');
    expect(() => buildWorkflowTurnContext({ ...request, mode: 'fresh', prior } as never)).toThrow();
  });
  it('accepts only the sole declared predecessor with matching run, head and pinned model', () => {
    const continued = { ...request, mode: 'continued' as const, prior };
    expect(buildWorkflowTurnContext(continued).encodedContext).toContain('private history');
    for (const bad of [
      { ...prior, binding: { ...binding, tenantId: 'other' } },
      { ...prior, binding: { ...binding, runId: 'other' } },
      { ...prior, binding: { ...binding, headSha: 'b'.repeat(40) } },
      { ...prior, model: { ...model, provider: 'other' } },
      { ...prior, model: { ...model, model: 'other' } },
      { ...prior, model: { ...model, modelRevision: 'other' } },
      { ...prior, turnId: 'other' },
    ])
      expect(() => buildWorkflowTurnContext({ ...continued, prior: bad })).toThrow();
    expect(() =>
      buildWorkflowTurnContext({ ...continued, turn: { ...turn, dependsOn: [] } }),
    ).toThrow();
    expect(() =>
      buildWorkflowTurnContext({
        ...continued,
        turn: { ...turn, dependsOn: ['previous', 'other'] },
      }),
    ).toThrow();
    expect(() =>
      buildWorkflowTurnContext({ ...continued, turn: { ...turn, id: 'previous' } }),
    ).toThrow();
  });
  it('exposes validated findings only, bound to the run and head', () => {
    const input = {
      ...request,
      mode: 'findings-only' as const,
      findings: { binding, records: [finding] },
    };
    const result = buildWorkflowTurnContext(input);
    expect(result.encodedContext).toContain('finding');
    expect(result.encodedContext).not.toContain('private history');
    expect(() =>
      buildWorkflowTurnContext({
        ...input,
        findings: { ...input.findings, transcript: prior.transcript },
      } as never),
    ).toThrow();
    expect(() =>
      buildWorkflowTurnContext({
        ...input,
        findings: { binding, records: [{ ...finding, headSha: 'b'.repeat(40) }] },
      }),
    ).toThrow();
    expect(() =>
      buildWorkflowTurnContext({
        ...input,
        findings: { binding: { ...binding, runId: 'other' }, records: [finding] },
      }),
    ).toThrow();
    expect(() =>
      buildWorkflowTurnContext({
        ...input,
        findings: { binding, records: [{ ...finding, severity: 'bad' }] },
      } as never),
    ).toThrow();
    expect(() =>
      buildWorkflowTurnContext({
        ...input,
        findings: { binding, records: [{ ...finding, transcript: 'secret' }] },
      } as never),
    ).toThrow();
  });
  it('isolates branches, avoids mutation, and has deterministic byte budgets', () => {
    const a = { ...request, mode: 'continued' as const, prior: structuredClone(prior) };
    const b = structuredClone(a);
    const before = buildWorkflowTurnContext(b);
    a.prior.transcript[0]!.content = 'different 🐈';
    expect(buildWorkflowTurnContext(b)).toEqual(before);
    expect(buildWorkflowTurnContext(a)).not.toEqual(before);
    expect(buildWorkflowTurnContext({ ...b, budgetBytes: before.byteLength })).toEqual(before);
    expect(() => buildWorkflowTurnContext({ ...b, budgetBytes: before.byteLength - 1 })).toThrow(
      'budget_exceeded',
    );
    expect(b.prior.transcript[0]!.content).toBe('private history');
  });
  it('rejects malformed base artifacts and mismatched base binding', () => {
    expect(() =>
      buildWorkflowTurnContext({
        ...request,
        mode: 'fresh',
        base: { ...base, contextHash: '0'.repeat(64) },
      }),
    ).toThrow();
    expect(() =>
      buildWorkflowTurnContext({
        ...request,
        mode: 'fresh',
        binding: { ...binding, runId: 'other' },
      }),
    ).toThrow();
    expect(() => buildWorkflowTurnContext({ ...request, mode: 'fresh', budgetBytes: 0 })).toThrow();
  });
});
