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

it('rejects invalid fusion metadata through the built public API', () => {
  const decision = evaluateAdditiveRouter({
    floor: {
      classification: classifyChangedAreas([]),
      context: { risk: 'low' },
      conditions: {},
      policy: { mandatoryAgents: [] },
    },
    floorDepth: 0,
    eligibleAgentKeys: ['clean-code', 'test-pilot'],
    proposal: { additionalAgents: ['clean-code', 'test-pilot'], justification: 'Review' },
  });
  const record = recordRoutingDecision(decision, { fusionGroups: [['clean-code', 'test-pilot']] });
  expect(PassiveRoutingRecordSchema.parse(JSON.parse(JSON.stringify(record)))).toEqual(record);
  expect(() =>
    recordRoutingDecision(decision, { fusionGroups: [['clean-code', 'outsider']] }),
  ).toThrow();
  expect(
    PassiveRoutingRecordSchema.safeParse({ ...record, selectedAgents: ['clean-code'] }).success,
  ).toBe(false);
});
