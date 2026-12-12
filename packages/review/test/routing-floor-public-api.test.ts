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
