import { readFileSync } from 'node:fs';
import { allocateFusionCalls, type AllocationManifest } from '@ctr/core';
import { describe, expect, it, vi } from 'vitest';
import { runFusionTurnProjection } from '../src/fusion-turn-projection.js';

type SmokeCase = {
  id: string;
  router: { selected: string[]; mandatory: string[]; groups: string[][] };
  escalation: { required: boolean; agent: string | null };
  budget: { remaining: number; callCost: number };
  expected: { calls: string[]; missing: string[]; remaining: number };
};

const fixture = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/budget-optimized-smoke-v1.json', import.meta.url),
    'utf8',
  ),
) as { version: 1; cases: SmokeCase[] };
const headSha = 'a'.repeat(40);
const manifest = (key: string) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../schemas/specialists/agent-${key}.v1.json`, import.meta.url),
      'utf8',
    ),
  );

describe('Budget optimized workflow smoke', () => {
  it('links the sequence source to issue 598', () => {
    const architectureNote = readFileSync(
      new URL('../../../docs/architecture/budget-optimized-smoke.md', import.meta.url),
      'utf8',
    );
    expect(architectureNote).toContain(
      '[#598](https://github.com/CompleteTech-Review/completetech-review-engine/issues/598)',
    );
  });

  it.each(fixture.cases)(
    '$id follows router, conditional escalation, and allocation order',
    async (scenario) => {
      const trace: string[] = ['router'];
      const selected = [...scenario.router.selected];
      const mandatory = [...scenario.router.mandatory];
      const unfundedEscalation: string[] = [];
      if (scenario.escalation.required) {
        trace.push('escalation-decision');
        if (scenario.escalation.agent && scenario.budget.remaining >= scenario.budget.callCost) {
          selected.push(scenario.escalation.agent);
          mandatory.push(scenario.escalation.agent);
        } else if (scenario.escalation.agent) unfundedEscalation.push(scenario.escalation.agent);
      }

      const manifests = selected.map(manifest);
      const allocation = allocateFusionCalls(
        manifests.map(({ key, fusion }: { key: string; fusion: AllocationManifest['fusion'] }) => ({
          key,
          fusion,
        })),
        mandatory,
        'low',
        scenario.router.groups,
      );
      expect(allocation.ok).toBe(true);
      if (!allocation.ok) throw new Error('Synthetic fusion allocation rejected');
      trace.push('allocate');

      let remaining = scenario.budget.remaining;
      const calls: string[] = [];
      const missing: string[] = [...unfundedEscalation];
      const completed = new Set<string>();
      const dedicated = vi.fn(async (agent: string) => {
        calls.push(`dedicated:${agent}`);
      });
      const fusedMembers: string[] = [];
      const projectedFindings: { agentId: string; headSha: string }[] = [];

      for (const call of allocation.calls) {
        const identity = `${call.kind}:${call.members.join('+')}`;
        if (remaining < scenario.budget.callCost) {
          missing.push(...mandatory.filter((key) => !completed.has(key)));
          break;
        }
        remaining -= scenario.budget.callCost;
        if (call.kind === 'fusion') {
          trace.push('fusion-turn');
          const groupManifests = call.members.map((key) =>
            manifests.find((item: { key: string }) => item.key === key)!,
          );
          const results = await runFusionTurnProjection(
            {
              manifests: groupManifests,
              mandatory,
              risk: 'low',
              sharedContext: 'Synthetic low-risk diff.',
              rubrics: groupManifests.map(
                (item: { key: string; rubricRef: { key: string; version: string } }) => ({
                  agentKey: item.key,
                  ref: item.rubricRef,
                  text: `Synthetic ${item.key} rubric.`,
                }),
              ),
            },
            headSha,
            async () => ({
              results: call.members.map((agentId) => ({ agentId, status: 'success' as const })),
              findings: [
                {
                  owner: call.members[0]!,
                  finding: {
                    id: `${scenario.id}-finding`,
                    fingerprint: `${scenario.id}-fingerprint`,
                    agentId: call.members[0]!,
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
                },
              ],
            }),
          );
          fusedMembers.push(...results.map(({ agentId }) => agentId));
          projectedFindings.push(
            ...results.flatMap(({ findings }) =>
              findings.map(({ agentId, headSha }) => ({ agentId, headSha })),
            ),
          );
          for (const { agentId, status } of results)
            if (status === 'success') completed.add(agentId);
          calls.push(identity);
        } else {
          trace.push('dedicated-turn');
          await dedicated(call.members[0]!);
          completed.add(call.members[0]!);
        }
      }

      expect(trace[0]).toBe('router');
      expect(trace.indexOf('allocate')).toBeGreaterThan(trace.indexOf('router'));
      expect(allocation.calls).toContainEqual({ kind: 'dedicated', members: ['data-guard'] });
      expect(fusedMembers).not.toContain('data-guard');
      expect(projectedFindings.every(({ headSha: findingHead }) => findingHead === headSha)).toBe(
        true,
      );
      expect(projectedFindings.every(({ agentId }) => fusedMembers.includes(agentId))).toBe(true);
      expect(new Set([...fusedMembers, ...dedicated.mock.calls.map(([agent]) => agent)]).size).toBe(
        fusedMembers.length + dedicated.mock.calls.length,
      );
      expect({ calls, missing, remaining }).toEqual(scenario.expected);
      if (missing.length) expect(calls.at(-1)).toBe(scenario.expected.calls.at(-1));
    },
  );
});
