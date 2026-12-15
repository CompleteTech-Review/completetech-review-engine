import { describe, expect, it } from 'vitest';
import {
  classifyChangedAreas,
  PassiveRoutingRecordSchema,
  recordRoutingDecision,
} from '../src/index.js';
import { evaluateAdditiveRouter } from '../src/additive-router.js';

describe('passive routing record', () => {
  it('round trips an actual decision and explicitly supplied metadata', () => {
    const decision = evaluateAdditiveRouter({
      floor: {
        classification: classifyChangedAreas(['docs/handbook.md']),
        context: { risk: 'low', labels: [] },
        conditions: {},
        policy: { mandatoryAgents: [] },
      },
      floorDepth: 1,
      eligibleAgentKeys: ['copy-desk'],
      proposal: { additionalAgents: ['copy-desk'], depth: 2, justification: 'Copy review' },
    });
    const record = recordRoutingDecision(decision, {
      risk: 'low',
      tiers: { 'copy-desk': 'standard' },
      fusionGroups: [['copy-desk']],
    });
    expect(PassiveRoutingRecordSchema.parse(JSON.parse(JSON.stringify(record)))).toEqual({
      ...decision,
      risk: 'low',
      tiers: { 'copy-desk': 'standard' },
      fusionGroups: [['copy-desk']],
    });
  });
  it('preserves absent metadata and unknown justification', () => {
    const decision = evaluateAdditiveRouter({
      floor: {
        classification: classifyChangedAreas([]),
        context: { risk: 'low', labels: [] },
        conditions: {},
        policy: { mandatoryAgents: [] },
      },
      floorDepth: 0,
      eligibleAgentKeys: [],
    });
    const record = recordRoutingDecision(decision);
    expect(record.justification).toBeNull();
    expect(record).not.toHaveProperty('tiers');
    expect(record).not.toHaveProperty('fusionGroups');
    expect(record).not.toHaveProperty('risk');
  });
});
