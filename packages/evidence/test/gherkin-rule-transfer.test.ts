import { describe, expect, it } from 'vitest';
import {
  GHERKIN_RULE_TRANSFER_VERSION,
  traceGherkinRuleTransfers,
  type GherkinRuleTransferSnapshot,
} from '../src/gherkin-rule-transfer.js';

const req1 = { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1' };
const req2 = { kind: 'issue' as const, identifier: 'acme/shop#7' };

const snapshot = (
  features: GherkinRuleTransferSnapshot['features'],
  complete = true,
): GherkinRuleTransferSnapshot => ({ features, complete });

describe('Gherkin rule transfer trace', () => {
  it('traces a retained scenario moving between rules even with no background edit', () => {
    const result = traceGherkinRuleTransfers({
      before: snapshot([
        {
          path: 'features/orders.feature',
          backgroundSteps: [{ id: 'step-feature-auth' }],
          rules: [
            { id: 'rule-a', backgroundSteps: [{ id: 'step-a-cart' }] },
            { id: 'rule-b', backgroundSteps: [{ id: 'step-b-invoice' }] },
          ],
          scenarios: [
            {
              id: 'scen-1',
              line: 12,
              name: 'checkout',
              membership: { scope: 'rule', ruleId: 'rule-a' },
              references: [req1, req2],
            },
          ],
        },
      ]),
      after: snapshot([
        {
          path: 'features/orders.feature',
          backgroundSteps: [{ id: 'step-feature-auth' }],
          rules: [
            { id: 'rule-a', backgroundSteps: [{ id: 'step-a-cart' }] },
            { id: 'rule-b', backgroundSteps: [{ id: 'step-b-invoice' }] },
          ],
          scenarios: [
            {
              id: 'scen-1',
              line: 24,
              name: 'checkout',
              membership: { scope: 'rule', ruleId: 'rule-b' },
              references: [req1, req2],
            },
          ],
        },
      ]),
      linkedTargets: [req1, req2],
      inventoryComplete: true,
    });

    expect(result.version).toBe(GHERKIN_RULE_TRANSFER_VERSION);
    expect(result.transfers).toEqual([
      {
        scenarioId: 'scen-1',
        path: 'features/orders.feature',
        line: 24,
        name: 'checkout',
        beforePath: 'features/orders.feature',
        beforeLine: 12,
        beforeMembership: { scope: 'rule', ruleId: 'rule-a' },
        afterMembership: { scope: 'rule', ruleId: 'rule-b' },
        scope: 'complete',
        beforeEffectiveStepIds: ['step-feature-auth', 'step-a-cart'],
        afterEffectiveStepIds: ['step-feature-auth', 'step-b-invoice'],
        lostStepIds: ['step-a-cart'],
        gainedStepIds: ['step-b-invoice'],
        retainedStepIds: ['step-feature-auth'],
        orderChanged: false,
        backgroundChanged: true,
        affectedRequirementKeys: ['acme/roadmap/REQ-1', 'acme/shop#7'],
      },
    ]);
    expect(result.correlation.resolved).toHaveLength(2);
    expect(result.correlation.resolved.every((row) => row.evidenceLevel === 'model_inferred')).toBe(
      true,
    );
  });

  it('distinguishes same-name scenarios in separate rules by explicit stable id', () => {
    const result = traceGherkinRuleTransfers({
      before: snapshot([
        {
          path: 'features/same-name.feature',
          backgroundSteps: [{ id: 'f-1' }],
          rules: [
            { id: 'rule-a', backgroundSteps: [{ id: 'a-1' }] },
            { id: 'rule-b', backgroundSteps: [{ id: 'b-1' }] },
          ],
          scenarios: [
            {
              id: 'scen-alpha',
              line: 10,
              name: 'duplicate title',
              membership: { scope: 'rule', ruleId: 'rule-a' },
              references: [req1],
            },
            {
              id: 'scen-beta',
              line: 20,
              name: 'duplicate title',
              membership: { scope: 'rule', ruleId: 'rule-b' },
              references: [req2],
            },
          ],
        },
      ]),
      after: snapshot([
        {
          path: 'features/same-name.feature',
          backgroundSteps: [{ id: 'f-1' }],
          rules: [
            { id: 'rule-a', backgroundSteps: [{ id: 'a-1' }] },
            { id: 'rule-b', backgroundSteps: [{ id: 'b-1' }] },
          ],
          scenarios: [
            {
              id: 'scen-alpha',
              line: 20,
              name: 'duplicate title',
              membership: { scope: 'rule', ruleId: 'rule-b' },
              references: [req1],
            },
            {
              id: 'scen-beta',
              line: 30,
              name: 'duplicate title',
              membership: { scope: 'rule', ruleId: 'rule-b' },
              references: [req2],
            },
          ],
        },
      ]),
      linkedTargets: [req1, req2],
      inventoryComplete: true,
    });

    expect(result.transfers).toHaveLength(1);
    expect(result.transfers[0]?.scenarioId).toBe('scen-alpha');
    expect(result.transfers[0]?.lostStepIds).toEqual(['a-1']);
    expect(result.transfers[0]?.gainedStepIds).toEqual(['b-1']);
    expect(result.correlation.resolved.map((row) => row.identifier)).toEqual([
      'acme/roadmap/REQ-1',
    ]);
  });

  it('reports a move between rules with identical backgrounds without claiming lost or gained steps', () => {
    const result = traceGherkinRuleTransfers({
      before: snapshot([
        {
          path: 'features/identical.feature',
          backgroundSteps: [{ id: 'f-1' }],
          rules: [
            { id: 'rule-a', backgroundSteps: [{ id: 'shared-1' }, { id: 'shared-2' }] },
            { id: 'rule-b', backgroundSteps: [{ id: 'shared-1' }, { id: 'shared-2' }] },
          ],
          scenarios: [
            {
              id: 'scen-1',
              line: 10,
              name: 'same bg',
              membership: { scope: 'rule', ruleId: 'rule-a' },
              references: [req1],
            },
          ],
        },
      ]),
      after: snapshot([
        {
          path: 'features/identical.feature',
          backgroundSteps: [{ id: 'f-1' }],
          rules: [
            { id: 'rule-a', backgroundSteps: [{ id: 'shared-1' }, { id: 'shared-2' }] },
            { id: 'rule-b', backgroundSteps: [{ id: 'shared-1' }, { id: 'shared-2' }] },
          ],
          scenarios: [
            {
              id: 'scen-1',
              line: 20,
              name: 'same bg',
              membership: { scope: 'rule', ruleId: 'rule-b' },
              references: [req1],
            },
          ],
        },
      ]),
      linkedTargets: [req1],
      inventoryComplete: true,
    });

    expect(result.transfers).toEqual([
      expect.objectContaining({
        scenarioId: 'scen-1',
        scope: 'complete',
        lostStepIds: [],
        gainedStepIds: [],
        retainedStepIds: ['f-1', 'shared-1', 'shared-2'],
        orderChanged: false,
        backgroundChanged: false,
        affectedRequirementKeys: [],
      }),
    ]);
    expect(result.correlation.resolved).toEqual([]);
  });

  it('detects step order changes when moving between rules with reordered identical steps', () => {
    const result = traceGherkinRuleTransfers({
      before: snapshot([
        {
          path: 'features/reordered.feature',
          backgroundSteps: [{ id: 'f-1' }],
          rules: [
            { id: 'rule-a', backgroundSteps: [{ id: 's-1' }, { id: 's-2' }] },
            { id: 'rule-b', backgroundSteps: [{ id: 's-2' }, { id: 's-1' }] },
          ],
          scenarios: [
            {
              id: 'scen-1',
              line: 10,
              name: 'reordered',
              membership: { scope: 'rule', ruleId: 'rule-a' },
              references: [req1],
            },
          ],
        },
      ]),
      after: snapshot([
        {
          path: 'features/reordered.feature',
          backgroundSteps: [{ id: 'f-1' }],
          rules: [
            { id: 'rule-a', backgroundSteps: [{ id: 's-1' }, { id: 's-2' }] },
            { id: 'rule-b', backgroundSteps: [{ id: 's-2' }, { id: 's-1' }] },
          ],
          scenarios: [
            {
              id: 'scen-1',
              line: 20,
              name: 'reordered',
              membership: { scope: 'rule', ruleId: 'rule-b' },
              references: [req1],
            },
          ],
        },
      ]),
      linkedTargets: [req1],
      inventoryComplete: true,
    });

    expect(result.transfers[0]).toEqual(
      expect.objectContaining({
        lostStepIds: [],
        gainedStepIds: [],
        orderChanged: true,
        backgroundChanged: true,
        affectedRequirementKeys: ['acme/roadmap/REQ-1'],
      }),
    );
    expect(result.correlation.resolved).toHaveLength(1);
  });

  it('traces moves into and out of a rule while preserving unchanged feature inheritance', () => {
    const result = traceGherkinRuleTransfers({
      before: snapshot([
        {
          path: 'features/membership.feature',
          backgroundSteps: [{ id: 'f-base' }],
          rules: [{ id: 'rule-a', backgroundSteps: [{ id: 'r-step' }] }],
          scenarios: [
            {
              id: 'scen-into',
              line: 5,
              name: 'moves in',
              membership: { scope: 'feature' },
              references: [req1],
            },
            {
              id: 'scen-out',
              line: 15,
              name: 'moves out',
              membership: { scope: 'rule', ruleId: 'rule-a' },
              references: [req2],
            },
            {
              id: 'scen-stay-feature',
              line: 25,
              name: 'stays feature only',
              membership: { scope: 'feature' },
              references: [req1],
            },
          ],
        },
      ]),
      after: snapshot([
        {
          path: 'features/membership.feature',
          backgroundSteps: [{ id: 'f-base' }],
          rules: [{ id: 'rule-a', backgroundSteps: [{ id: 'r-step' }] }],
          scenarios: [
            {
              id: 'scen-into',
              line: 15,
              name: 'moves in',
              membership: { scope: 'rule', ruleId: 'rule-a' },
              references: [req1],
            },
            {
              id: 'scen-out',
              line: 6,
              name: 'moves out',
              membership: { scope: 'feature' },
              references: [req2],
            },
            {
              id: 'scen-stay-feature',
              line: 26,
              name: 'stays feature only',
              membership: { scope: 'feature' },
              references: [req1],
            },
          ],
        },
      ]),
      linkedTargets: [req1, req2],
      inventoryComplete: true,
    });

    expect(result.transfers).toHaveLength(2);
    expect(result.transfers[0]).toEqual(
      expect.objectContaining({
        scenarioId: 'scen-out',
        beforeMembership: { scope: 'rule', ruleId: 'rule-a' },
        afterMembership: { scope: 'feature' },
        beforeEffectiveStepIds: ['f-base', 'r-step'],
        afterEffectiveStepIds: ['f-base'],
        lostStepIds: ['r-step'],
        gainedStepIds: [],
        retainedStepIds: ['f-base'],
        backgroundChanged: true,
      }),
    );
    expect(result.transfers[1]).toEqual(
      expect.objectContaining({
        scenarioId: 'scen-into',
        beforeMembership: { scope: 'feature' },
        afterMembership: { scope: 'rule', ruleId: 'rule-a' },
        beforeEffectiveStepIds: ['f-base'],
        afterEffectiveStepIds: ['f-base', 'r-step'],
        lostStepIds: [],
        gainedStepIds: ['r-step'],
        retainedStepIds: ['f-base'],
        backgroundChanged: true,
      }),
    );
    expect(result.correlation.resolved).toHaveLength(2);
  });

  it('distinguishes unknown membership from explicit feature-only scope and marks missing links unknown', () => {
    const result = traceGherkinRuleTransfers({
      before: snapshot([
        {
          path: 'features/unknown.feature',
          backgroundSteps: [{ id: 'f-base' }],
          rules: [{ id: 'rule-a', backgroundSteps: [{ id: 'r-step' }] }],
          scenarios: [
            {
              id: 'scen-unknown',
              line: 10,
              name: 'unknown membership',
              membership: { scope: 'unknown' },
              references: [req1],
            },
            {
              id: 'scen-feature',
              line: 20,
              name: 'explicit feature only',
              membership: { scope: 'feature' },
              references: [req2],
            },
          ],
        },
      ]),
      after: snapshot([
        {
          path: 'features/unknown.feature',
          backgroundSteps: [{ id: 'f-base' }],
          rules: [{ id: 'rule-a', backgroundSteps: [{ id: 'r-step' }] }],
          scenarios: [
            {
              id: 'scen-unknown',
              line: 10,
              name: 'unknown membership',
              membership: { scope: 'rule', ruleId: 'rule-a' },
              references: [req1],
            },
            {
              id: 'scen-feature',
              line: 20,
              name: 'explicit feature only',
              membership: { scope: 'feature' },
              references: [req2],
            },
          ],
        },
      ]),
      linkedTargets: [],
      inventoryComplete: true,
    });

    expect(result.transfers).toEqual([
      {
        scenarioId: 'scen-unknown',
        path: 'features/unknown.feature',
        line: 10,
        name: 'unknown membership',
        beforePath: 'features/unknown.feature',
        beforeLine: 10,
        beforeMembership: { scope: 'unknown' },
        afterMembership: { scope: 'rule', ruleId: 'rule-a' },
        scope: 'incomplete',
        beforeEffectiveStepIds: [],
        afterEffectiveStepIds: ['f-base', 'r-step'],
        lostStepIds: [],
        gainedStepIds: [],
        retainedStepIds: [],
        orderChanged: false,
        backgroundChanged: null,
        affectedRequirementKeys: ['acme/roadmap/REQ-1'],
      },
    ]);
    expect(result.correlation.missing).toEqual([
      expect.objectContaining({ identifier: 'acme/roadmap/REQ-1', status: 'unknown' }),
    ]);
  });

  it('marks missing links unknown when either snapshot is incomplete and retains ambiguous links', () => {
    const result = traceGherkinRuleTransfers({
      before: snapshot(
        [
          {
            path: 'features/incomplete.feature',
            backgroundSteps: [],
            rules: [
              { id: 'rule-a', backgroundSteps: [{ id: 'a' }] },
              { id: 'rule-b', backgroundSteps: [{ id: 'b' }] },
            ],
            scenarios: [
              {
                id: 'scen-1',
                line: 10,
                name: 'moved',
                membership: { scope: 'rule', ruleId: 'rule-a' },
                references: [req1, req2],
              },
            ],
          },
        ],
        false,
      ),
      after: snapshot([
        {
          path: 'features/incomplete.feature',
          backgroundSteps: [],
          rules: [
            { id: 'rule-a', backgroundSteps: [{ id: 'a' }] },
            { id: 'rule-b', backgroundSteps: [{ id: 'b' }] },
          ],
          scenarios: [
            {
              id: 'scen-1',
              line: 20,
              name: 'moved',
              membership: { scope: 'rule', ruleId: 'rule-b' },
              references: [req1, req2],
            },
          ],
        },
      ]),
      linkedTargets: [
        { ...req1, source: 'projects' },
        { ...req1, source: 'issue-body' },
      ],
      inventoryComplete: true,
    });

    expect(result.correlation.ambiguous).toHaveLength(1);
    expect(result.correlation.missing).toEqual([
      expect.objectContaining({ identifier: 'acme/shop#7', status: 'unknown' }),
    ]);
  });

  it('ignores non-retained scenarios added or removed between snapshots', () => {
    const result = traceGherkinRuleTransfers({
      before: snapshot([
        {
          path: 'features/churn.feature',
          backgroundSteps: [],
          rules: [{ id: 'rule-a', backgroundSteps: [{ id: 'a' }] }],
          scenarios: [
            {
              id: 'scen-removed',
              line: 5,
              name: 'removed',
              membership: { scope: 'rule', ruleId: 'rule-a' },
              references: [req1],
            },
          ],
        },
      ]),
      after: snapshot([
        {
          path: 'features/churn.feature',
          backgroundSteps: [],
          rules: [{ id: 'rule-a', backgroundSteps: [{ id: 'a' }] }],
          scenarios: [
            {
              id: 'scen-added',
              line: 6,
              name: 'added',
              membership: { scope: 'rule', ruleId: 'rule-a' },
              references: [req2],
            },
          ],
        },
      ]),
      linkedTargets: [req1, req2],
      inventoryComplete: true,
    });

    expect(result.transfers).toEqual([]);
    expect(result.correlation.resolved).toEqual([]);
  });

  it('rejects duplicate scenario, rule, step, and feature identities and unknown rule references', () => {
    const base = {
      before: snapshot([
        {
          path: 'features/valid.feature',
          backgroundSteps: [{ id: 'f-1' }],
          rules: [{ id: 'rule-a', backgroundSteps: [{ id: 'r-1' }] }],
          scenarios: [
            {
              id: 'scen-1',
              line: 5,
              name: 'one',
              membership: { scope: 'rule', ruleId: 'rule-a' },
              references: [],
            },
          ],
        },
      ]),
      after: snapshot([]),
      linkedTargets: [],
      inventoryComplete: true,
    };

    // Duplicate scenario id across features
    expect(() =>
      traceGherkinRuleTransfers({
        ...base,
        before: snapshot([
          base.before.features[0]!,
          {
            path: 'features/other.feature',
            backgroundSteps: [],
            rules: [],
            scenarios: [
              {
                id: 'scen-1',
                line: 9,
                name: 'other',
                membership: { scope: 'feature' },
                references: [],
              },
            ],
          },
        ]),
      }),
    ).toThrow();

    // Duplicate rule id within a feature
    expect(() =>
      traceGherkinRuleTransfers({
        ...base,
        before: snapshot([
          {
            ...base.before.features[0]!,
            rules: [
              { id: 'rule-a', backgroundSteps: [] },
              { id: 'rule-a', backgroundSteps: [] },
            ],
          },
        ]),
      }),
    ).toThrow();

    // Duplicate step id within feature background
    expect(() =>
      traceGherkinRuleTransfers({
        ...base,
        before: snapshot([
          {
            ...base.before.features[0]!,
            backgroundSteps: [{ id: 'f-1' }, { id: 'f-1' }],
          },
        ]),
      }),
    ).toThrow();

    // Duplicate step id within rule background
    expect(() =>
      traceGherkinRuleTransfers({
        ...base,
        before: snapshot([
          {
            ...base.before.features[0]!,
            rules: [{ id: 'rule-a', backgroundSteps: [{ id: 'r-1' }, { id: 'r-1' }] }],
          },
        ]),
      }),
    ).toThrow();

    // Duplicate feature path
    expect(() =>
      traceGherkinRuleTransfers({
        ...base,
        before: snapshot([base.before.features[0]!, base.before.features[0]!]),
      }),
    ).toThrow();

    // Unknown ruleId in membership
    expect(() =>
      traceGherkinRuleTransfers({
        ...base,
        before: snapshot([
          {
            ...base.before.features[0]!,
            scenarios: [
              {
                id: 'scen-1',
                line: 5,
                name: 'one',
                membership: { scope: 'rule', ruleId: 'does-not-exist' },
                references: [],
              },
            ],
          },
        ]),
      }),
    ).toThrow();

    // Oversized feature list
    expect(() =>
      traceGherkinRuleTransfers({
        ...base,
        before: snapshot(Array(10001).fill(base.before.features[0])),
      }),
    ).toThrow();
  });
});
