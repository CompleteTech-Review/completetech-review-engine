import { classifyChangedAreas } from '@ctr/core';
import type { RoutingDecisionKey, RoutingDecisionRecord, RoutingDecisionStore } from '@ctr/db';
import { describe, expect, it } from 'vitest';
import { recordCompleteRoutingHandoff } from '../src/complete-routing-handoff.js';

const key: RoutingDecisionKey = {
  tenantId: '00000000-0000-4000-8000-000000000001',
  runId: '00000000-0000-4000-8000-000000000002',
  snapshotId: '00000000-0000-4000-8000-000000000003',
  headSha: 'a'.repeat(40),
  inputDigest: 'b'.repeat(64),
};
const base = {
  key,
  floorDepth: 2,
  modelId: '00000000-0000-4000-8000-000000000004',
  modelVersion: 3,
  routing: {
    floor: {
      classification: classifyChangedAreas(['docs/formatting.md']),
      context: { risk: 'low' as const },
      conditions: { 'handbook-editor': { paths: ['docs/**'] } },
      policy: { mandatoryAgents: ['style-guide-reviewer'] },
    },
    floorDepth: 2,
    eligibleAgentKeys: ['heading-editor', 'word-wrap-editor'],
    proposal: {
      additionalAgents: ['heading-editor', 'word-wrap-editor'],
      depth: 3,
      justification: 'Review headings and formatting.',
    },
  },
  metadata: {
    risk: 'medium' as const,
    tiers: {
      'doc-smith': 'standard',
      'handbook-editor': 'standard',
      'style-guide-reviewer': 'enhanced',
      'heading-editor': 'standard',
      'word-wrap-editor': 'standard',
    },
    fusionGroups: [['heading-editor', 'word-wrap-editor']],
  },
};

function memoryStore(options: { passive?: boolean; mismatch?: boolean } = {}) {
  let stored: RoutingDecisionRecord | null = null;
  let writes = 0;
  const store: RoutingDecisionStore = {
    async read() {
      return stored;
    },
    async record(receiptKey, value) {
      writes += 1;
      if (receiptKey.inputDigest !== key.inputDigest) throw new Error('wrong key');
      if (stored && JSON.stringify(stored) !== JSON.stringify(value)) throw new Error('conflict');
      stored = options.passive
        ? {
            ...value,
            decision: {
              ...value.decision,
              risk: undefined,
              tiers: undefined,
              fusionGroups: undefined,
            } as unknown as RoutingDecisionRecord['decision'],
          }
        : value;
      return options.mismatch ? { ...value, modelVersion: value.modelVersion + 1 } : stored;
    },
  };
  return { store, writes: () => writes };
}

describe('complete routing handoff', () => {
  it('records actual mandatory and additional selections with trusted complete metadata', async () => {
    const memory = memoryStore();
    const result = await recordCompleteRoutingHandoff(base, { store: memory.store });
    expect(result.selectedAgents).toEqual([
      'doc-smith',
      'handbook-editor',
      'heading-editor',
      'style-guide-reviewer',
      'word-wrap-editor',
    ]);
    expect(result.risk).toBe('medium');
    expect(memory.writes()).toBe(1);
  });

  it('rejects absent justification and partial tiers before writing', async () => {
    const memory = memoryStore();
    await expect(
      recordCompleteRoutingHandoff(
        { ...base, routing: { ...base.routing, proposal: null } },
        { store: memory.store },
      ),
    ).rejects.toThrow();
    await expect(
      recordCompleteRoutingHandoff(
        { ...base, metadata: { ...base.metadata, tiers: { 'doc-smith': 'standard' } } },
        { store: memory.store },
      ),
    ).rejects.toThrow();
    expect(memory.writes()).toBe(0);
  });

  it('rejects invalid fusion groups before writing', async () => {
    const memory = memoryStore();
    await expect(
      recordCompleteRoutingHandoff(
        { ...base, metadata: { ...base.metadata, fusionGroups: [['style-guide-reviewer']] } },
        { store: memory.store },
      ),
    ).rejects.toThrow();
    expect(memory.writes()).toBe(0);
  });

  it('does not accept a passive-only acknowledgement', async () => {
    const memory = memoryStore({ passive: true });
    await expect(recordCompleteRoutingHandoff(base, { store: memory.store })).rejects.toThrow(
      'acknowledgement',
    );
  });

  it('accepts exact idempotent replay and rejects conflicting replay', async () => {
    const memory = memoryStore();
    const first = await recordCompleteRoutingHandoff(base, { store: memory.store });
    await expect(recordCompleteRoutingHandoff(base, { store: memory.store })).resolves.toEqual(
      first,
    );
    await expect(
      recordCompleteRoutingHandoff(
        { ...base, metadata: { ...base.metadata, risk: 'high' } },
        { store: memory.store },
      ),
    ).rejects.toThrow('conflict');
  });

  it('rejects a mismatched store acknowledgement', async () => {
    const memory = memoryStore({ mismatch: true });
    await expect(recordCompleteRoutingHandoff(base, { store: memory.store })).rejects.toThrow(
      'acknowledgement',
    );
  });
});
