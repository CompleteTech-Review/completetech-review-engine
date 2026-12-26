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

it('records the restricted dependency bot floor without proposed additions or depth', () => {
  const scope = { repositoryId: '123', pullNumber: 12, headSha: 'a'.repeat(40) };
  const decision = evaluateAdditiveRouter({
    floor: {
      classification: classifyChangedAreas(['docs/handbook.md']),
      context: { risk: 'low' },
      conditions: {},
      policy: { mandatoryAgents: [] },
      dependencyBot: {
        author: { host: 'github.com', id: '49699333', login: 'dependabot[bot]', type: 'Bot' },
        scope,
      },
    },
    floorDepth: 1,
    eligibleAgentKeys: ['clean-code'],
    proposal: { additionalAgents: ['clean-code'], depth: 4, justification: 'Extra review' },
  });
  const record = recordRoutingDecision(decision, { risk: 'low' });
  expect(record.selectedAgents).toEqual(record.mandatoryAgents);
  expect(record.selectedAgents).toContain('supply-shield');
  expect(record.selectedAgents).not.toContain('clean-code');
  expect(record.depth).toBe(1);
  expect(record.justification).toBe('Extra review');
  expect(PassiveRoutingRecordSchema.parse(JSON.parse(JSON.stringify(record)))).toEqual(record);
});
