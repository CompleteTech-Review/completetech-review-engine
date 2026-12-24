import {
  classifyChangedAreas,
  evaluateRoutingFloor,
  ROUTING_FLOOR_TABLE_V1,
  ROUTING_FLOOR_TABLE_VERSION,
  RoutingFloorTableSchema,
  type RoutingFloorInput,
} from '@ctr/core';
import { expect, it } from 'vitest';

it('evaluates the versioned routing floor through the core package root', () => {
  const input: RoutingFloorInput = {
    classification: classifyChangedAreas(['docs/formatting.md']),
    context: { risk: 'low' },
    conditions: { 'handbook-editor': { paths: ['docs/**'] } },
    policy: { mandatoryAgents: ['style-guide-reviewer'] },
  };

  expect(ROUTING_FLOOR_TABLE_VERSION).toBe('ctr-routing-floor-v1');
  expect(RoutingFloorTableSchema.parse(ROUTING_FLOOR_TABLE_V1)).toEqual(ROUTING_FLOOR_TABLE_V1);
  expect(evaluateRoutingFloor(input)).toEqual({
    tableVersion: ROUTING_FLOOR_TABLE_VERSION,
    mandatoryAgents: ['doc-smith', 'handbook-editor', 'style-guide-reviewer'],
  });
});

it('applies the dependency bot floor through the published core entry point', () => {
  const scope = { repositoryId: '123', pullNumber: 12, headSha: 'a'.repeat(40) };
  const input: RoutingFloorInput = {
    classification: classifyChangedAreas(['src/api/routes.ts']),
    context: { risk: 'high' },
    conditions: {},
    policy: { mandatoryAgents: ['policy-reviewer'] },
    dependencyBot: {
      author: { host: 'github.com', id: '49699333', login: 'dependabot[bot]', type: 'Bot' },
      scope,
    },
  };
  expect(evaluateRoutingFloor(input).mandatoryAgents).toEqual([
    'policy-reviewer',
    'release-guard',
    'supply-shield',
  ]);
  expect(
    evaluateRoutingFloor({
      ...input,
      dependencyBot: {
        ...input.dependencyBot!,
        request: { command: '/review full', actorId: '44', permission: 'write', scope },
      },
    }).mandatoryAgents,
  ).toEqual(['api-shield', 'clean-code', 'policy-reviewer']);
});
