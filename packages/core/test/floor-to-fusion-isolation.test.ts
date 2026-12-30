import { describe, expect, it } from 'vitest';
import { allocateFusionCalls } from '../src/fusion-call-allocation.js';
import { classifyChangedAreas } from '../src/routing-areas.js';
import { evaluateRoutingFloor } from '../src/routing-floor.js';

const scope = { repositoryId: '123', pullNumber: 42, headSha: 'a'.repeat(40) };
const conditions = { 'test-pilot': { labels: ['needs-tests'] } };
const changedPaths = ['src/main.ts'];
const linkedIssueObservation = {
  scope,
  issues: [{ issueNumber: 596, specialistIds: ['locale-guard'] }],
};
const selection = [
  'clean-code',
  'test-pilot',
  'locale-guard',
  'data-guard',
  'threat-sentinel',
  'trust-keeper',
  'doc-smith',
  'frontend-forge',
].map((key) => ({ key, fusion: { eligible: true, attribution: 'per-agent' as const } }));
const compatibleGroups = [selection.map(({ key }) => key)];

function mandatory(policyMandatoryAgents: string[]) {
  return evaluateRoutingFloor({
    classification: classifyChangedAreas(changedPaths),
    context: { risk: 'low', labels: ['needs-tests'] },
    conditions,
    policy: { mandatoryAgents: policyMandatoryAgents },
    reviewScope: scope,
    linkedIssueObservation,
  }).mandatoryAgents;
}

describe('routing floor to fusion isolation', () => {
  it('allocates the actual floor, protecting agents 09/10/11 and sharing eligible peers', () => {
    const required = mandatory([]);
    expect(required).toEqual(['clean-code', 'locale-guard', 'test-pilot']);
    const result = allocateFusionCalls(selection, required, 'low', compatibleGroups);

    expect(result).toEqual({
      ok: true,
      calls: [
        { kind: 'dedicated', members: ['clean-code'] },
        { kind: 'dedicated', members: ['test-pilot'] },
        { kind: 'dedicated', members: ['locale-guard'] },
        { kind: 'dedicated', members: ['data-guard'] },
        { kind: 'dedicated', members: ['threat-sentinel'] },
        { kind: 'dedicated', members: ['trust-keeper'] },
        { kind: 'fusion', members: ['doc-smith', 'frontend-forge'] },
      ],
    });
    for (const key of [...required, 'data-guard', 'threat-sentinel', 'trust-keeper']) {
      expect(result.ok && result.calls.filter(({ members }) => members.includes(key))).toHaveLength(
        1,
      );
      expect(result.ok && result.calls.find(({ members }) => members.includes(key))?.kind).toBe(
        'dedicated',
      );
    }
  });

  it('keeps floor and allocation correct across input permutations and a second policy snapshot', () => {
    const required = mandatory([]);
    const reversed = [...selection].reverse();
    const reversedFloor = evaluateRoutingFloor({
      classification: classifyChangedAreas([...changedPaths].reverse()),
      context: { risk: 'low', labels: ['needs-tests'] },
      conditions: Object.fromEntries(Object.entries(conditions).reverse()),
      policy: { mandatoryAgents: [] },
      reviewScope: scope,
      linkedIssueObservation: {
        scope,
        issues: [{ issueNumber: 596, specialistIds: ['locale-guard'] }],
      },
    }).mandatoryAgents;
    expect(reversedFloor).toEqual(required);
    const reversedResult = allocateFusionCalls(reversed, [...required].reverse(), 'low', [
      reversed.map(({ key }) => key),
    ]);
    expect(
      reversedResult.ok && reversedResult.calls.find(({ kind }) => kind === 'fusion')?.members,
    ).toEqual(['frontend-forge', 'doc-smith']);

    const secondRequired = mandatory(['doc-smith']);
    expect(secondRequired).toEqual([...required, 'doc-smith'].sort());
    const secondResult = allocateFusionCalls(selection, secondRequired, 'low', compatibleGroups);
    expect(
      secondResult.ok && secondResult.calls.find(({ members }) => members.includes('doc-smith')),
    ).toEqual({ kind: 'dedicated', members: ['doc-smith'] });
    expect(
      secondResult.ok &&
        secondResult.calls.find(({ members }) => members.includes('frontend-forge')),
    ).toEqual({ kind: 'dedicated', members: ['frontend-forge'] });
  });

  it('rejects allocation when any resolved mandatory identity is absent', () => {
    const required = mandatory([]);
    expect(allocateFusionCalls(selection, required, 'low', compatibleGroups).ok).toBe(true);
    expect(
      allocateFusionCalls(
        selection.filter(({ key }) => key !== 'locale-guard'),
        required,
        'low',
        [compatibleGroups[0]!.filter((key) => key !== 'locale-guard')],
      ),
    ).toEqual({ ok: false });
  });
});
