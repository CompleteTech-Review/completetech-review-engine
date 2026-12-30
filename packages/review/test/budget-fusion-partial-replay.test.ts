import { readFileSync } from 'node:fs';
import { allocateFusionCalls, type AllocationManifest } from '@ctr/core';
import { describe, expect, it, vi } from 'vitest';
import { runFusionTurnProjection } from '../src/fusion-turn-projection.js';

type Case = {
  id: string;
  response: {
    results: { agentId: string; status: 'success' | 'failed' }[];
    findings: { owner: string; findingAgentId: string }[];
  };
  expected: {
    trace: string[];
    turns: number;
    remaining: number;
    members: { agentId: string; status: string; findingOwners: string[] }[];
    outstandingMandatory: string[];
  };
};

const fixture = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/budget-fusion-partial-replay-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  version: 1;
  profile: string;
  budget: { calls: number; callCost: number };
  members: string[];
  mandatoryDedicated: string[];
  cases: Case[];
};
const headSha = 'a'.repeat(40);
const manifest = (key: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../schemas/specialists/agent-${key}.v1.json`, import.meta.url),
      'utf8',
    ),
  );

describe('Budget fusion partial response replay', () => {
  it('documents the offline evaluation limits', () => {
    const documentation = readFileSync(
      new URL('../../../docs/evaluation/budget-fusion-partial-replay.md', import.meta.url),
      'utf8',
    );
    expect(documentation).toContain('does not register a preset');
    expect(documentation).toContain('does not invoke models');
  });

  it.each(fixture.cases)('$id preserves incomplete member and budget state', async (scenario) => {
    const manifests = [...fixture.members, ...fixture.mandatoryDedicated].map(manifest);
    const allocation = allocateFusionCalls(
      manifests.map(({ key, fusion }: { key: string; fusion: AllocationManifest['fusion'] }) => ({
        key,
        fusion,
      })),
      fixture.mandatoryDedicated,
      'low',
      [fixture.members],
    );
    expect(allocation.ok).toBe(true);
    if (!allocation.ok) throw new Error('Synthetic fusion allocation rejected');

    const fusionCall = allocation.calls.find(({ kind }) => kind === 'fusion');
    expect(fusionCall?.members).toEqual(fixture.members);
    const fusionManifests = fixture.members.map((key) =>
      manifests.find((item: { key: string }) => item.key === key)!,
    );
    const trace: string[] = ['allocate'];
    const actualTurns: string[] = [];
    let remaining = fixture.budget.calls;
    let projected: Awaited<ReturnType<typeof runFusionTurnProjection>> = [];
    let projectionRejected = false;
    const dedicated = vi.fn(async (agentId: string) => {
      void agentId;
    });

    expect(remaining).toBeGreaterThanOrEqual(fixture.budget.callCost);
    remaining -= fixture.budget.callCost;
    trace.push('fusion-turn');
    actualTurns.push('fusion');
    try {
      projected = await runFusionTurnProjection(
        {
          manifests: fusionManifests,
          mandatory: fixture.mandatoryDedicated,
          risk: 'low',
          sharedContext: 'Synthetic low-risk diff.',
          rubrics: fusionManifests.map(
            (item: { key: string; rubricRef: { key: string; version: string } }) => ({
              agentKey: item.key,
              ref: item.rubricRef,
              text: `Synthetic ${item.key} rubric.`,
            }),
          ),
        },
        headSha,
        async () => ({
          results: scenario.response.results,
          findings: scenario.response.findings.map(({ owner, findingAgentId }, index) => ({
            owner,
            finding: {
              id: `${scenario.id}-${index}`,
              fingerprint: `${scenario.id}-fingerprint-${index}`,
              agentId: findingAgentId,
              title: 'Synthetic attributed finding',
              body: 'Synthetic evidence.',
              severity: 'low',
              evidenceLevel: 'static_tool',
              confidence: 0.9,
              file: 'src/example.ts',
              line: 1,
              status: 'open',
              headSha,
            },
          })),
        }),
      );
    } catch {
      projectionRejected = true;
      trace.push('projection-rejected');
    }

    expect(projectionRejected).toBe(scenario.id === 'invalid-owner-rejects-without-retry');
    if (!trace.includes('projection-rejected')) {
      for (const call of allocation.calls) {
        if (call.kind !== 'dedicated') continue;
        if (remaining < fixture.budget.callCost) break;
        remaining -= fixture.budget.callCost;
        trace.push(`dedicated-turn:${call.members[0]}`);
        await dedicated(call.members[0]!);
      }
    }

    const outstandingMandatory = fixture.mandatoryDedicated.filter(
      (key) => !dedicated.mock.calls.some(([called]) => called === key),
    );
    expect({
      trace,
      turns: actualTurns.length + dedicated.mock.calls.length,
      remaining,
      members: projected.map(({ agentId, status, findings }) => ({
        agentId,
        status,
        findingOwners: findings.map(({ agentId: owner }) => owner),
      })),
      outstandingMandatory,
    }).toEqual(scenario.expected);
    expect(actualTurns).toHaveLength(1);
  });
});
