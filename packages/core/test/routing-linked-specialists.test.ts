import { describe, expect, it } from 'vitest';
import { classifyChangedAreas } from '../src/routing-areas.js';
import { evaluateRoutingFloor, evaluateRoutingFloorWithMode } from '../src/routing-floor.js';

const scope = { repositoryId: '123', pullNumber: 42, headSha: 'a'.repeat(40) };
const base = {
  classification: classifyChangedAreas(['src/main.ts']),
  context: { risk: 'high' as const, labels: ['needs-review'] },
  conditions: { 'condition-agent': { labels: ['needs-review'] } },
  policy: { mandatoryAgents: ['organization-agent'] },
};
const observation = {
  scope,
  issues: [
    { issueNumber: 1, specialistIds: ['perf-lens', 'perf-lens', 'clean-code'] },
    { issueNumber: 2, specialistIds: ['perf-lens', 'test-pilot'] },
  ],
};

describe('linked-issue specialists in the routing floor', () => {
  it('unions and deduplicates both issues while retaining area, condition and policy members', () => {
    expect(
      evaluateRoutingFloor({ ...base, reviewScope: scope, linkedIssueObservation: observation }),
    ).toEqual({
      tableVersion: 'ctr-routing-floor-v1',
      mandatoryAgents: [
        'clean-code',
        'condition-agent',
        'organization-agent',
        'perf-lens',
        'test-pilot',
      ],
    });
  });

  it('preserves the legacy floor when omitted or empty and when specialists are removed', () => {
    const legacy = evaluateRoutingFloor(base);
    expect(
      evaluateRoutingFloor({
        ...base,
        reviewScope: scope,
        linkedIssueObservation: { scope, issues: [] },
      }),
    ).toEqual(legacy);
    expect(
      evaluateRoutingFloor({
        ...base,
        reviewScope: scope,
        linkedIssueObservation: { scope, issues: [{ issueNumber: 1, specialistIds: [] }] },
      }),
    ).toEqual(legacy);
    const withSpecialists = evaluateRoutingFloor({
      ...base,
      reviewScope: scope,
      linkedIssueObservation: observation,
    });
    expect(
      legacy.mandatoryAgents.every((agent) => withSpecialists.mandatoryAgents.includes(agent)),
    ).toBe(true);
  });

  it.each([
    ['repository', { ...scope, repositoryId: '124' }],
    ['pull request', { ...scope, pullNumber: 43 }],
    ['head', { ...scope, headSha: 'b'.repeat(40) }],
  ])('rejects an observation with a mismatched %s', (_label, wrongScope) => {
    expect(() =>
      evaluateRoutingFloor({
        ...base,
        reviewScope: scope,
        linkedIssueObservation: { ...observation, scope: wrongScope },
      }),
    ).toThrow();
  });

  it('requires the independent trusted review binding and validates observation contents', () => {
    expect(() => evaluateRoutingFloor({ ...base, linkedIssueObservation: observation })).toThrow();
    expect(() =>
      evaluateRoutingFloor({
        ...base,
        reviewScope: scope,
        linkedIssueObservation: { scope, issues: [{ issueNumber: 0, specialistIds: [''] }] },
      }),
    ).toThrow();
  });

  it.each([
    ['repository', { ...scope, repositoryId: '124' }],
    ['pull request', { ...scope, pullNumber: 43 }],
    ['head', { ...scope, headSha: 'b'.repeat(40) }],
  ])('rejects dependency-bot facts from a different %s', (_label, staleScope) => {
    const dependencyBot = {
      scope: staleScope,
      author: { host: 'github.com', id: '49699333', login: 'dependabot[bot]', type: 'Bot' },
      request: {
        command: '/review full',
        actorId: '1',
        permission: 'write' as const,
        scope: staleScope,
      },
    };
    expect(() =>
      evaluateRoutingFloorWithMode({
        ...base,
        dependencyBot,
        reviewScope: scope,
        linkedIssueObservation: observation,
      }),
    ).toThrow();
    expect(() =>
      evaluateRoutingFloorWithMode({ ...base, dependencyBot, reviewScope: scope }),
    ).toThrow();
  });

  it('does not change dependency-bot authorization while adding specialists', () => {
    const dependencyBot = {
      scope,
      author: { host: 'github.com', id: '49699333', login: 'dependabot[bot]', type: 'Bot' },
    };
    const result = evaluateRoutingFloorWithMode({
      ...base,
      dependencyBot,
      reviewScope: scope,
      linkedIssueObservation: observation,
    });
    expect(result.restrictedBot).toBe(true);
    expect(result.mandatoryAgents).toEqual([
      'clean-code',
      'condition-agent',
      'organization-agent',
      'perf-lens',
      'release-guard',
      'supply-shield',
      'test-pilot',
    ]);
  });
});
