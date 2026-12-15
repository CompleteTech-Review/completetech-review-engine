import { classifyChangedAreas, PassiveRoutingRecordSchema, recordRoutingDecision } from '@ctr/core';
import { evaluateAdditiveRouter } from '@ctr/core/additive-router';
import { expect, it } from 'vitest';

it('round trips a routing record through the built core package', () => {
  const decision = evaluateAdditiveRouter({
    floor: {
      classification: classifyChangedAreas(['docs/handbook.md']),
      context: { risk: 'low' },
      conditions: {},
      policy: { mandatoryAgents: [] },
    },
    floorDepth: 1,
    eligibleAgentKeys: [],
  });
  const record = recordRoutingDecision(decision);
  expect(PassiveRoutingRecordSchema.parse(JSON.parse(JSON.stringify(record)))).toEqual(decision);
  expect(record.justification).toBeNull();
  expect(record).not.toHaveProperty('tiers');
  expect(record).not.toHaveProperty('fusionGroups');
  expect(record).not.toHaveProperty('risk');
});
