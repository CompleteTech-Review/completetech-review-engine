import { describe, expect, it } from 'vitest';
import { decidePlanningUnitAccounting } from '../src/planning-unit-accounting.js';
import { planObjectDiff, type InventorySnapshot } from '../src/plan-object-diff.js';
import { projectPartialWriteReceipt, type ReceiptEvidence } from '../src/partial-write-receipt.js';
import { renderVerifiedReceiptComment } from '../src/verified-receipt-comment.js';

const binding = {
  repository: 'repo:acme/project',
  session: 'session-17',
  version: 4,
  digest: 'draft-digest-v4',
} as const;
const scope = { tenantId: 'tenant-9', repositoryId: 'repo-42', sessionKey: 'session-17' } as const;
const approved = [
  { key: 'issue:setup', digest: 'issue-content-v4' },
  { key: 'label:ready', digest: 'label-content-v4' },
] as const;
const inventory: InventorySnapshot = {
  repository: binding.repository,
  complete: true,
  objects: [{ key: 'label:ready', digest: 'old-label-content', id: 'label-88' }],
};
const plan = planObjectDiff(binding.repository, approved, inventory);
const allEvidence: ReceiptEvidence[] = [
  { binding, key: 'issue:setup', type: 'begin_write', atMs: 100 },
  {
    binding,
    key: 'issue:setup',
    type: 'read_back',
    observation: { key: 'issue:setup', id: 'issue-301', digest: 'issue-content-v4' },
  },
  { binding, key: 'label:ready', type: 'begin_write', atMs: 200 },
  {
    binding,
    key: 'label:ready',
    type: 'read_back',
    observation: { key: 'label:ready', id: 'label-88', digest: 'label-content-v4' },
  },
];
const approvedCounts = { issue: 1, label: 1, milestone: 0, sub_issue: 0, blocked_by: 0 } as const;

// Explicit fixture mapping: receipt repository/session/version/digest map to the
// accounting repository/session and the committed draft version used by this test.
const identityMap = {
  repository: new Map([[binding.repository, scope.repositoryId]]),
  session: new Map([[binding.session, scope.sessionKey]]),
  version: new Map([[binding.version, 'draft-v4']]),
};

function terminalFromVerifiedReceipt(evidence: readonly ReceiptEvidence[]) {
  const accountingScope = {
    ...scope,
    repositoryId: identityMap.repository.get(binding.repository)!,
    sessionKey: identityMap.session.get(binding.session)!,
  };
  const receipt = projectPartialWriteReceipt(binding, plan, evidence);
  if (receipt.firstUnresolved || receipt.verified.length !== plan.length) return undefined;
  // Renderer validation is the fixture's gate for calling this evidence verified.
  renderVerifiedReceiptComment({
    binding,
    approvedBinding: binding,
    plan,
    evidence,
    approvedCounts,
    issueNumbers: [{ key: 'issue:setup', number: 301 }],
    ready: 1,
    projectUrl: 'https://github.com/acme/projects/7',
    firstViewUrl: 'https://github.com/acme/projects/7/views/1',
  });
  return {
    kind: 'receipt' as const,
    scope: accountingScope,
    draftVersion: identityMap.version.get(binding.version)!,
    receiptId: `${binding.session}:${binding.version}:${binding.digest}`,
    verified: true as const,
  };
}

function postAfterVerification(evidence: readonly ReceiptEvidence[], sink: string[]): void {
  const comment = renderVerifiedReceiptComment({
    binding,
    approvedBinding: binding,
    plan,
    evidence,
    approvedCounts,
    issueNumbers: [{ key: 'issue:setup', number: 301 }],
    ready: 1,
    projectUrl: 'https://github.com/acme/projects/7',
    firstViewUrl: 'https://github.com/acme/projects/7/views/1',
  });
  sink.push(comment);
}

describe('receipt and planning unit accounting replay', () => {
  it('keeps reservations outstanding after a partial write', () => {
    const partial = allEvidence.slice(0, 2);
    const projected = projectPartialWriteReceipt(binding, plan, partial);
    expect(projected.verified).toHaveLength(1);
    expect(projected.remaining.map(({ key }) => key)).toEqual(['label:ready']);
    expect(terminalFromVerifiedReceipt(partial)).toBeUndefined();
    expect(
      decidePlanningUnitAccounting({
        scope,
        quoteUnits: 3,
        initialDraftVersion: 'draft-v4',
        rewrites: [],
      }),
    ).toEqual([
      {
        key: JSON.stringify(['planning-units-v1', ...Object.values(scope), 'base']),
        kind: 'reserve',
        units: 3,
      },
    ]);
  });

  it('rejects a stale draft and posts nothing for rejected evidence', () => {
    const completeTerminal = terminalFromVerifiedReceipt(allEvidence)!;
    expect(() =>
      decidePlanningUnitAccounting({
        scope,
        quoteUnits: 3,
        initialDraftVersion: 'draft-v3',
        rewrites: [{ scope, draftVersion: 'draft-v4' }],
        terminal: { ...completeTerminal, draftVersion: 'draft-v3' },
      }),
    ).toThrow('latest draft');

    const rejected = allEvidence.map((event, index) =>
      index === allEvidence.length - 1 && event.type === 'read_back'
        ? { ...event, observation: { ...event.observation!, digest: 'stale-digest' } }
        : event,
    );
    const sink: string[] = [];
    expect(() => postAfterVerification(rejected, sink)).toThrow();
    expect(sink).toEqual([]);
  });

  it('settles complete matching readback once with stable keys on replay', () => {
    const terminal = terminalFromVerifiedReceipt(allEvidence)!;
    const input = {
      scope,
      quoteUnits: 3,
      initialDraftVersion: 'draft-v3',
      rewrites: [
        { scope, draftVersion: 'draft-v4' },
        { scope, draftVersion: 'draft-v4' }, // duplicate rewrite delivery
      ],
      terminal,
    };
    const first = decidePlanningUnitAccounting(input);
    const replay = decidePlanningUnitAccounting(input);
    expect(first).toEqual(replay);
    expect(first.map(({ kind, units }) => [kind, units])).toEqual([
      ['reserve', 3],
      ['reserve', 1],
      ['settle', 4],
    ]);
    expect(new Set(first.map(({ key }) => key)).size).toBe(first.length);
    expect(first.at(-1)?.key).toBe(
      JSON.stringify(['planning-units-v1', ...Object.values(scope), 'terminal']),
    );
  });

  it('releases on abandonment with the same total and terminal key as settlement', () => {
    const common = {
      scope,
      quoteUnits: 3,
      initialDraftVersion: 'draft-v3',
      rewrites: [
        { scope, draftVersion: 'draft-v4' },
        { scope, draftVersion: 'draft-v4' },
      ],
    };
    const settlement = decidePlanningUnitAccounting({
      ...common,
      terminal: terminalFromVerifiedReceipt(allEvidence)!,
    });
    const abandonment = decidePlanningUnitAccounting({
      ...common,
      terminal: { kind: 'abandoned', scope },
    });
    expect(abandonment.at(-1)).toMatchObject({ kind: 'release', units: 4 });
    expect(abandonment.at(-1)?.key).toBe(settlement.at(-1)?.key);
    expect(
      decidePlanningUnitAccounting({ ...common, terminal: { kind: 'abandoned', scope } }),
    ).toEqual(abandonment);
  });
});
