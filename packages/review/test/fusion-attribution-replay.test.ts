import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { allocateFusionCalls, splitFusionResults, type AllocationManifest } from '@ctr/core';
import { runFusionRubrics, type FusionTurnRequest } from '../src/fusion-rubric-runner.js';

const manifest = (key: string) => {
  const pinned = JSON.parse(
    readFileSync(
      new URL(`../../../schemas/specialists/agent-${key}.v1.json`, import.meta.url),
      'utf8',
    ),
  );
  return {
    ...pinned,
    name: `Synthetic ${pinned.name}`,
    scope: 'Synthetic offline attribution replay manifest.',
  };
};

const headSha = 'a'.repeat(40);
const finding = (id: string, agentId: string) => ({
  id,
  fingerprint: `fingerprint-${id}`,
  agentId,
  title: `${agentId} finding`,
  body: 'Synthetic evidence from the shared response.',
  severity: 'medium',
  evidenceLevel: 'static_tool',
  confidence: 0.9,
  file: 'src/example.ts',
  line: 4,
  status: 'open',
  headSha,
});

const replayInput = () => {
  const manifests = [
    manifest('clean-code'),
    manifest('test-pilot'),
    manifest('data-guard'),
    manifest('threat-sentinel'),
    manifest('trust-keeper'),
    manifest('ship-ready'),
    manifest('api-shield'),
  ];
  const selected: AllocationManifest[] = manifests.map(({ key, fusion }) => ({ key, fusion }));
  const mandatory = ['api-shield'];
  const allocation = allocateFusionCalls(selected, mandatory, 'low', [
    selected.map(({ key }) => key),
  ]);
  if (!allocation.ok) throw new Error('Synthetic low-risk allocation was rejected');
  const fusionCall = allocation.calls.find(({ kind }) => kind === 'fusion');
  if (!fusionCall) throw new Error('Synthetic low-risk allocation had no fusion call');
  const fusionManifests = fusionCall.members.map((key) =>
    manifests.find((item: { key: string }) => item.key === key)!,
  );
  return {
    allocation,
    mandatory,
    manifests: fusionManifests,
    rubrics: fusionManifests.map(
      (item: { key: string; rubricRef: { key: string; version: string } }) => ({
        agentKey: item.key,
        ref: item.rubricRef,
        text: `Pinned synthetic rubric ${item.rubricRef.key}@${item.rubricRef.version}`,
      }),
    ),
  };
};

describe('fusion attribution replay through public core helpers', () => {
  it('allocates only eligible low-risk specialists, captures one request, and splits by trusted membership', async () => {
    const data = replayInput();
    expect(data.allocation.calls).toEqual([
      { kind: 'fusion', members: ['clean-code', 'test-pilot'] },
      { kind: 'dedicated', members: ['data-guard'] },
      { kind: 'dedicated', members: ['threat-sentinel'] },
      { kind: 'dedicated', members: ['trust-keeper'] },
      { kind: 'dedicated', members: ['ship-ready'] },
      { kind: 'dedicated', members: ['api-shield'] },
    ]);

    const captured: FusionTurnRequest[] = [];
    const syntheticResponse = {
      results: [
        { agentId: 'test-pilot', status: 'success' as const },
        { agentId: 'clean-code', status: 'success' as const },
      ],
      findings: [{ owner: 'clean-code', finding: finding('cc-1', 'clean-code') }],
    };
    const turn = vi.fn(async (request: FusionTurnRequest) => {
      captured.push(request);
      return syntheticResponse;
    });
    const result = await runFusionRubrics(
      {
        manifests: data.manifests,
        mandatory: data.mandatory,
        risk: 'low',
        sharedContext: 'Synthetic diff shared once.',
        rubrics: data.rubrics,
      },
      turn,
    );

    expect(turn).toHaveBeenCalledOnce();
    expect(captured).toHaveLength(1);
    expect(captured[0]!.sharedContext).toBe('Synthetic diff shared once.');
    expect(captured[0]!.sections.map(({ agentKey }) => agentKey)).toEqual([
      'clean-code',
      'test-pilot',
    ]);
    expect(captured[0]!.sections.every(({ rubricRef }) => rubricRef.version === '0.1.0')).toBe(
      true,
    );
    expect(captured[0]!.sections.map(({ agentKey }) => agentKey)).not.toContain('api-shield');

    expect(
      splitFusionResults({
        members: data.allocation.calls[0]!.members,
        headSha,
        ...result,
      }),
    ).toEqual([
      {
        agentId: 'clean-code',
        status: 'success',
        findings: [finding('cc-1', 'clean-code')],
        count: 1,
      },
      { agentId: 'test-pilot', status: 'success', findings: [], count: 0 },
    ]);
  });

  it('keeps a missing result explicit while preserving allocation membership order', () => {
    expect(
      splitFusionResults({
        members: ['clean-code', 'test-pilot'],
        headSha,
        results: [{ agentId: 'test-pilot', status: 'success' }],
        findings: [],
      }),
    ).toEqual([
      { agentId: 'clean-code', status: 'missing', findings: [], count: 0 },
      { agentId: 'test-pilot', status: 'success', findings: [], count: 0 },
    ]);
  });

  it.each([
    [
      'owner mismatch',
      (input: ReturnType<typeof replayResponse>) => {
        input.findings[0]!.finding.agentId = 'test-pilot';
      },
    ],
    [
      'wrong head',
      (input: ReturnType<typeof replayResponse>) => {
        input.findings[0]!.finding.headSha = 'b'.repeat(40);
      },
    ],
  ])('rejects %s for the entire split', (_label, mutate) => {
    const input = replayResponse();
    mutate(input);
    expect(() =>
      splitFusionResults({ members: ['clean-code', 'test-pilot'], headSha, ...input }),
    ).toThrow();
  });
});

function replayResponse() {
  return {
    results: [
      { agentId: 'clean-code', status: 'success' as const },
      { agentId: 'test-pilot', status: 'success' as const },
    ],
    findings: [{ owner: 'clean-code', finding: finding('cc-1', 'clean-code') }],
  };
}
