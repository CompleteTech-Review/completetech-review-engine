import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { runFusionTurnProjection } from '../src/fusion-turn-projection.js';
import type { FusionTurnRequest } from '../src/fusion-rubric-runner.js';

const headSha = 'a'.repeat(40);
const manifest = (key: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../schemas/specialists/agent-${key}.v1.json`, import.meta.url),
      'utf8',
    ),
  );
const input = () => {
  const manifests = [manifest('clean-code'), manifest('test-pilot')];
  return {
    manifests,
    mandatory: [] as string[],
    risk: 'low',
    sharedContext: 'synthetic diff',
    rubrics: manifests.map(
      (item: { key: string; rubricRef: { key: string; version: string } }) => ({
        agentKey: item.key,
        ref: item.rubricRef,
        text: `Rubric for ${item.key}`,
      }),
    ),
  };
};
const finding = (agentId: string, sha = headSha) => ({
  id: `${agentId}-finding`,
  fingerprint: `${agentId}-fingerprint`,
  agentId,
  title: `${agentId} finding`,
  body: 'Synthetic evidence.',
  severity: 'medium',
  evidenceLevel: 'static_tool',
  confidence: 0.9,
  file: 'src/example.ts',
  line: 3,
  status: 'open',
  headSha: sha,
});
const successResults = () => [
  { agentId: 'clean-code', status: 'success' as const },
  { agentId: 'test-pilot', status: 'success' as const },
];

describe('fusion turn projection', () => {
  it('binds reordered response results to the validated section order and reviewed head', async () => {
    const turn = vi.fn(async () => ({
      results: [
        { agentId: 'test-pilot', status: 'success' as const },
        { agentId: 'clean-code', status: 'success' as const },
      ],
      findings: [{ owner: 'test-pilot', finding: finding('test-pilot') }],
    }));
    const projected = await runFusionTurnProjection(input(), headSha, turn);
    expect(turn).toHaveBeenCalledOnce();
    expect(projected.map(({ agentId }) => agentId)).toEqual(['clean-code', 'test-pilot']);
    expect(projected.map(({ status }) => status)).toEqual(['success', 'success']);
    expect(projected[1]!.findings).toEqual([finding('test-pilot')]);
  });

  it('preserves a missing member and an explicit failed member', async () => {
    const projected = await runFusionTurnProjection(input(), headSha, async () => ({
      results: [{ agentId: 'clean-code', status: 'failed' as const }],
      findings: [],
    }));
    expect(projected.map(({ agentId, status }) => [agentId, status])).toEqual([
      ['clean-code', 'failed'],
      ['test-pilot', 'missing'],
    ]);
  });

  it.each([
    ['cross-owner finding', () => [{ owner: 'clean-code', finding: finding('test-pilot') }]],
    ['stale head', () => [{ owner: 'clean-code', finding: finding('clean-code', 'b'.repeat(40)) }]],
  ])('rejects %s without retrying', async (_label, makeFindings) => {
    const turn = vi.fn(async () => ({ results: successResults(), findings: makeFindings() }));
    await expect(runFusionTurnProjection(input(), headSha, turn)).rejects.toThrow();
    expect(turn).toHaveBeenCalledOnce();
  });

  it('pins membership before the callback can mutate its request', async () => {
    const turn = vi.fn(async (request: FusionTurnRequest) => {
      const mutableRequest = request as unknown as { sections: { agentKey: string }[] };
      mutableRequest.sections[0]!.agentKey = 'outsider';
      mutableRequest.sections.reverse();
      return {
        results: successResults(),
        findings: [{ owner: 'clean-code', finding: finding('clean-code') }],
      };
    });
    const projected = await runFusionTurnProjection(input(), headSha, turn);
    expect(projected.map(({ agentId }) => agentId)).toEqual(['clean-code', 'test-pilot']);
    expect(projected[0]!.findings).toEqual([finding('clean-code')]);
  });

  it('checks cancellation after the turn returns', async () => {
    const controller = new AbortController();
    const turn = vi.fn(async () => {
      controller.abort(new Error('cancelled after turn'));
      return { results: successResults(), findings: [] };
    });
    await expect(
      runFusionTurnProjection(input(), headSha, turn, controller.signal),
    ).rejects.toThrow('cancelled after turn');
    expect(turn).toHaveBeenCalledOnce();
  });
});
