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
      eligibleAgentKeys: ['clean-code', 'test-pilot'],
      proposal: {
        additionalAgents: ['clean-code', 'test-pilot'],
        depth: 2,
        justification: 'Copy review',
      },
    });
    const record = recordRoutingDecision(decision, {
      risk: 'low',
      tiers: { 'clean-code': 'standard' },
      fusionGroups: [['clean-code', 'test-pilot']],
    });
    expect(PassiveRoutingRecordSchema.parse(JSON.parse(JSON.stringify(record)))).toEqual({
      ...decision,
      risk: 'low',
      tiers: { 'clean-code': 'standard' },
      fusionGroups: [['clean-code', 'test-pilot']],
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
  it('rejects inconsistent records through both schema parsing and the helper', () => {
    const decision = {
      tableVersion: 'ctr-routing-floor-v1' as const,
      mandatoryAgents: ['arch-guard'],
      selectedAgents: [
        'arch-guard',
        'clean-code',
        'test-pilot',
        'copy-desk',
        'index-reader',
        'data-guard',
      ],
      depth: 1,
      justification: null,
    };
    const invalid = [
      { ...decision, selectedAgents: ['clean-code'] },
      { ...decision, selectedAgents: [...decision.selectedAgents, 'clean-code'] },
      { ...decision, mandatoryAgents: ['arch-guard', 'arch-guard'] },
      { ...decision, tiers: { outsider: 'standard' } },
      { ...decision, fusionGroups: [['clean-code']] },
      { ...decision, fusionGroups: [['clean-code', 'clean-code']] },
      { ...decision, fusionGroups: [['clean-code', 'outsider']] },
      { ...decision, fusionGroups: [['clean-code', 'arch-guard']] },
      { ...decision, fusionGroups: [['clean-code', 'data-guard']] },
      {
        ...decision,
        fusionGroups: [
          ['clean-code', 'test-pilot'],
          ['test-pilot', 'copy-desk'],
        ],
      },
    ];
    for (const record of invalid) {
      expect(PassiveRoutingRecordSchema.safeParse(record).success).toBe(false);
      const { tiers, fusionGroups, ...candidate } = record as typeof decision & {
        tiers?: Record<string, string>;
        fusionGroups?: string[][];
      };
      expect(() => recordRoutingDecision(candidate, { tiers, fusionGroups })).toThrow();
    }
    expect(
      PassiveRoutingRecordSchema.safeParse({
        ...decision,
        fusionGroups: [
          ['clean-code', 'test-pilot'],
          ['copy-desk', 'index-reader'],
        ],
      }).success,
    ).toBe(true);
  });

  it('does not let metadata override decision fields at runtime', () => {
    const decision = evaluateAdditiveRouter({
      floor: {
        classification: classifyChangedAreas([]),
        context: { risk: 'low' },
        conditions: {},
        policy: { mandatoryAgents: [] },
      },
      floorDepth: 0,
      eligibleAgentKeys: [],
    });
    const metadata = { ...decision, selectedAgents: ['injected'], depth: 99, risk: 'low' as const };
    expect(recordRoutingDecision(decision, metadata)).toEqual({ ...decision, risk: 'low' });
  });
});
