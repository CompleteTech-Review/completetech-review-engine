import { describe, expect, it } from 'vitest';
import {
  assessArchUnitRuleInventory,
  type ArchUnitRuleInventoryEntry,
  type ArchUnitRuleInventorySnapshot,
} from '../src/archunit-rule-inventory.js';
import { normalizeJunit } from '../src/junit.js';
import { NormalizationError } from '../src/sarif.js';

const scope = { installationId: 10, repositoryId: 20, headSha: 'a'.repeat(40) };
const ruleA = { classname: 'com.example.ArchitectureTest', name: 'layers' };
const ruleB = { classname: 'com.example.ArchitectureTest', name: 'cycles' };
const unrelatedRule = { classname: 'com.example.SmokeTest', name: 'boots' };

function makeReport(
  body: string,
  tier: 0 | 1 | 2 = 1,
  toolName = 'archunit',
  toolVersion = '1.3.0',
) {
  return normalizeJunit(
    Buffer.from(`<testsuite name="arch">${body}</testsuite>`),
    { toolName, toolVersion, tier },
    [],
  );
}

function tc(
  rule: { classname: string; name: string },
  outcome: 'passed' | 'failed' | 'skipped' | 'error',
  message = 'secret-report-text-must-not-leak',
) {
  const attrs = `classname="${rule.classname}" name="${rule.name}"`;
  if (outcome === 'passed') return `<testcase ${attrs}/>`;
  if (outcome === 'skipped') return `<testcase ${attrs}><skipped message="${message}"/></testcase>`;
  if (outcome === 'error') return `<testcase ${attrs}><error message="${message}"/></testcase>`;
  return `<testcase ${attrs}><failure message="${message}"/></testcase>`;
}

function attributedReport(
  module: string,
  artifactId: string,
  body: string,
  overrides: Partial<{
    installationId: number;
    repositoryId: number;
    headSha: string;
    tier: 0 | 1 | 2;
    toolName: string;
  }> = {},
) {
  return {
    installationId: overrides.installationId ?? scope.installationId,
    repositoryId: overrides.repositoryId ?? scope.repositoryId,
    headSha: overrides.headSha ?? scope.headSha,
    attribution: { module, artifactId },
    evidence: makeReport(body, overrides.tier ?? 1, overrides.toolName ?? 'archunit'),
  };
}

function entry(
  module: string,
  rule: { classname: string; name: string },
): ArchUnitRuleInventoryEntry {
  return { module, classname: rule.classname, name: rule.name };
}

function snapshot(
  overrides: Partial<ArchUnitRuleInventorySnapshot> = {},
): ArchUnitRuleInventorySnapshot {
  return {
    scope,
    complete: true,
    expectedModule: 'billing',
    rule: ruleA,
    expectedRules: [entry('billing', ruleA), entry('billing', ruleB)],
    reports: [
      attributedReport('billing', 'art-billing-1', `${tc(ruleA, 'failed')}${tc(ruleB, 'passed')}`),
    ],
    ...overrides,
  };
}

describe('assessArchUnitRuleInventory', () => {
  it('observes two rules in one artifact and keeps finding promotion tied to verified failure checks', () => {
    const result = assessArchUnitRuleInventory(snapshot());

    expect(result.inventoryState).toBe('evaluated');
    expect(result.assessment).toMatchObject({
      state: 'matched',
      evidenceLevel: 'test_reproduced',
      module: 'billing',
      matchedArtifactIds: ['art-billing-1'],
    });
    expect(result.observed).toEqual([
      {
        module: 'billing',
        classname: ruleA.classname,
        name: ruleA.name,
        status: 'failed',
        artifactId: 'art-billing-1',
      },
      {
        module: 'billing',
        classname: ruleB.classname,
        name: ruleB.name,
        status: 'passed',
        artifactId: 'art-billing-1',
      },
    ]);
    expect(result.skipped).toEqual([]);
    expect(result.missing).toEqual([]);
    expect(result.ambiguous).toEqual([]);
    expect(JSON.stringify(result)).not.toContain('secret-report-text-must-not-leak');
  });

  it('detects missing rules inside a module even when every expected module uploaded a report', () => {
    const result = assessArchUnitRuleInventory(
      snapshot({
        expectedRules: [entry('billing', ruleA), entry('billing', ruleB), entry('orders', ruleA)],
        reports: [
          attributedReport('billing', 'art-billing-1', tc(ruleA, 'passed')),
          attributedReport('orders', 'art-orders-1', tc(ruleA, 'passed')),
        ],
      }),
    );

    expect(result.inventoryState).toBe('evaluated');
    expect(result.assessment).toMatchObject({
      state: 'unmatched',
      evidenceLevel: null,
      module: 'billing',
      matchedArtifactIds: [],
    });
    expect(result.observed).toEqual([
      {
        module: 'billing',
        classname: ruleA.classname,
        name: ruleA.name,
        status: 'passed',
        artifactId: 'art-billing-1',
      },
      {
        module: 'orders',
        classname: ruleA.classname,
        name: ruleA.name,
        status: 'passed',
        artifactId: 'art-orders-1',
      },
    ]);
    expect(result.missing).toEqual([entry('billing', ruleB)]);
    expect(result.skipped).toEqual([]);
    expect(result.ambiguous).toEqual([]);
  });

  it('does not satisfy an expected rule using a matching rule in another module', () => {
    const result = assessArchUnitRuleInventory(
      snapshot({
        expectedRules: [entry('billing', ruleB)],
        reports: [
          attributedReport('billing', 'art-billing-1', tc(ruleA, 'failed')),
          attributedReport('orders', 'art-orders-1', tc(ruleB, 'passed')),
        ],
      }),
    );

    expect(result.inventoryState).toBe('evaluated');
    expect(result.missing).toEqual([entry('billing', ruleB)]);
    expect(result.observed).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.ambiguous).toEqual([]);
    // Finding promotion still reuses module attribution independently of inventory list.
    expect(result.assessment).toMatchObject({
      state: 'matched',
      evidenceLevel: 'test_reproduced',
      module: 'billing',
      matchedArtifactIds: ['art-billing-1'],
    });
  });

  it('ignores unrelated suites and test cases when classifying expected rules', () => {
    const result = assessArchUnitRuleInventory(
      snapshot({
        expectedRules: [entry('billing', ruleA)],
        reports: [
          attributedReport(
            'billing',
            'art-billing-1',
            `${tc(unrelatedRule, 'failed')}${tc(ruleA, 'passed')}`,
          ),
        ],
      }),
    );

    expect(result.inventoryState).toBe('evaluated');
    expect(result.observed).toEqual([
      {
        module: 'billing',
        classname: ruleA.classname,
        name: ruleA.name,
        status: 'passed',
        artifactId: 'art-billing-1',
      },
    ]);
    expect(result.skipped).toEqual([]);
    expect(result.missing).toEqual([]);
    expect(result.ambiguous).toEqual([]);
    expect(result.assessment.evidenceLevel).toBeNull();
  });

  it('reports skipped-only coverage separately and does not promote', () => {
    const result = assessArchUnitRuleInventory(
      snapshot({
        expectedRules: [entry('billing', ruleA)],
        reports: [attributedReport('billing', 'art-billing-1', tc(ruleA, 'skipped'))],
      }),
    );

    expect(result.inventoryState).toBe('evaluated');
    expect(result.observed).toEqual([]);
    expect(result.skipped).toEqual([
      {
        module: 'billing',
        classname: ruleA.classname,
        name: ruleA.name,
        status: 'skipped',
        artifactId: 'art-billing-1',
      },
    ]);
    expect(result.missing).toEqual([]);
    expect(result.ambiguous).toEqual([]);
    expect(result.assessment).toMatchObject({
      state: 'unmatched',
      evidenceLevel: null,
      matchedArtifactIds: [],
    });
    expect(JSON.stringify(result)).not.toContain('secret-report-text-must-not-leak');
  });

  it('reports conflicting repeated executions as ambiguous without exposing report text', () => {
    const result = assessArchUnitRuleInventory(
      snapshot({
        expectedRules: [entry('billing', ruleA), entry('billing', ruleB)],
        reports: [
          attributedReport('billing', 'art-billing-2', tc(ruleA, 'passed')),
          attributedReport(
            'billing',
            'art-billing-1',
            `${tc(ruleA, 'failed')}${tc(ruleB, 'error')}`,
          ),
        ],
      }),
    );

    expect(result.inventoryState).toBe('evaluated');
    expect(result.ambiguous).toEqual([
      {
        module: 'billing',
        classname: ruleA.classname,
        name: ruleA.name,
        matchCount: 2,
        artifactIds: ['art-billing-1', 'art-billing-2'],
        statuses: ['failed', 'passed'],
      },
    ]);
    expect(result.observed).toEqual([
      {
        module: 'billing',
        classname: ruleB.classname,
        name: ruleB.name,
        status: 'error',
        artifactId: 'art-billing-1',
      },
    ]);
    expect(result.skipped).toEqual([]);
    expect(result.missing).toEqual([]);
    expect(result.assessment).toMatchObject({
      state: 'unmatched',
      evidenceLevel: null,
      matchedArtifactIds: [],
    });
    expect(JSON.stringify(result)).not.toContain('secret-report-text-must-not-leak');
  });

  it('preserves the distinction between an empty inventory and an incomplete collection', () => {
    const empty = assessArchUnitRuleInventory(snapshot({ expectedRules: [] }));
    const incompleteEmpty = assessArchUnitRuleInventory(
      snapshot({ complete: false, expectedRules: [] }),
    );
    const incompleteNonEmpty = assessArchUnitRuleInventory(snapshot({ complete: false }));

    expect(empty.inventoryState).toBe('empty');
    expect(empty.observed).toEqual([]);
    expect(empty.skipped).toEqual([]);
    expect(empty.missing).toEqual([]);
    expect(empty.ambiguous).toEqual([]);
    expect(empty.assessment.state).toBe('matched');

    expect(incompleteEmpty.inventoryState).toBe('unknown');
    expect(incompleteEmpty.inventoryMessage).not.toBe(empty.inventoryMessage);
    expect(incompleteEmpty.assessment).toMatchObject({ state: 'unknown', evidenceLevel: null });

    expect(incompleteNonEmpty.inventoryState).toBe('unknown');
    expect(incompleteNonEmpty.observed).toEqual([]);
    expect(incompleteNonEmpty.skipped).toEqual([]);
    expect(incompleteNonEmpty.missing).toEqual([]);
    expect(incompleteNonEmpty.ambiguous).toEqual([]);
    expect(incompleteNonEmpty.assessment).toMatchObject({ state: 'unknown', evidenceLevel: null });
  });

  it('reports every expected rule as missing when CI evidence is absent', () => {
    const result = assessArchUnitRuleInventory(snapshot({ reports: [] }));

    expect(result.inventoryState).toBe('evaluated');
    expect(result.assessment).toMatchObject({
      state: 'absent',
      evidenceLevel: null,
      module: 'billing',
      matchedArtifactIds: [],
    });
    expect(result.missing).toEqual([entry('billing', ruleA), entry('billing', ruleB)]);
    expect(result.observed).toEqual([]);
    expect(result.skipped).toEqual([]);
    expect(result.ambiguous).toEqual([]);
  });

  it('rejects stale head SHAs, mismatched scope, and invalid provenance', () => {
    expect(() =>
      assessArchUnitRuleInventory(
        snapshot({
          reports: [
            attributedReport('orders', 'art-stale', tc(ruleA, 'failed'), {
              headSha: 'b'.repeat(40),
            }),
          ],
        }),
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      assessArchUnitRuleInventory(
        snapshot({
          complete: false,
          reports: [
            attributedReport('orders', 'art-stale', tc(ruleA, 'failed'), {
              headSha: 'b'.repeat(40),
            }),
          ],
        }),
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      assessArchUnitRuleInventory(
        snapshot({
          reports: [
            attributedReport('billing', 'art-tool', tc(ruleA, 'failed'), { toolName: 'surefire' }),
          ],
        }),
      ),
    ).toThrow(NormalizationError);
  });

  it('rejects duplicate or invalid inventory entries', () => {
    expect(() =>
      assessArchUnitRuleInventory(
        snapshot({ expectedRules: [entry('billing', ruleA), entry('billing', ruleA)] }),
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      assessArchUnitRuleInventory(
        snapshot({
          expectedRules: [{ module: ' billing', classname: ruleA.classname, name: ruleA.name }],
        }),
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      assessArchUnitRuleInventory(
        snapshot({ expectedRules: [{ module: 'billing', classname: '  ', name: ruleA.name }] }),
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      assessArchUnitRuleInventory(
        snapshot({ expectedRules: [{ module: 'billing', classname: ruleA.classname, name: '' }] }),
      ),
    ).toThrow(NormalizationError);
  });
});
