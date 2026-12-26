import { describe, expect, it } from 'vitest';
import { CompleteRoutingRecordSchema } from '../src/index.js';

const complete = {
  tableVersion: 'ctr-routing-floor-v1',
  mandatoryAgents: ['doc-smith'],
  selectedAgents: ['doc-smith', 'clean-code', 'test-pilot'],
  depth: 1,
  justification: 'Review the changes.',
  risk: 'low',
  tiers: { 'doc-smith': 'standard', 'clean-code': 'standard', 'test-pilot': 'enhanced' },
  fusionGroups: [['clean-code', 'test-pilot']],
};

describe('complete routing record', () => {
  it('round trips complete decisions including an explicit empty grouping', () => {
    expect(CompleteRoutingRecordSchema.parse(JSON.parse(JSON.stringify(complete)))).toEqual(
      complete,
    );
    expect(
      CompleteRoutingRecordSchema.parse({ ...complete, fusionGroups: [] }).fusionGroups,
    ).toEqual([]);
  });

  it('rejects unknown top-level fields, including misspelled policy', () => {
    for (const value of [
      { ...complete, unexpected: true },
      { ...complete, polciy: 'strict' },
    ]) {
      expect(CompleteRoutingRecordSchema.safeParse(value).success).toBe(false);
    }
    expect(CompleteRoutingRecordSchema.parse({ ...complete, policy: 'strict' }).policy).toBe(
      'strict',
    );
  });

  it('rejects missing or inconsistent decision facts', () => {
    const { risk: _risk, ...noRisk } = complete;
    const { tiers: _tiers, ...noTiers } = complete;
    const { fusionGroups: _groups, ...noGroups } = complete;
    for (const value of [
      noRisk,
      noTiers,
      noGroups,
      { ...complete, justification: null },
      { ...complete, justification: '  ' },
      { ...complete, tiers: { 'doc-smith': 'standard' } },
      { ...complete, tiers: { ...complete.tiers, outsider: 'standard' } },
      { ...complete, tiers: { ...complete.tiers, 'clean-code': '  ' } },
      { ...complete, fusionGroups: [['doc-smith', 'clean-code']] },
      { ...complete, selectedAgents: ['clean-code', 'test-pilot'] },
    ])
      expect(CompleteRoutingRecordSchema.safeParse(value).success).toBe(false);
  });
});
