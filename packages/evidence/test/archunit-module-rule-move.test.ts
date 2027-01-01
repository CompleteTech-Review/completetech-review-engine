import { describe, expect, it } from 'vitest';
import {
  reconcileArchUnitModuleRuleMoves,
  type ArchUnitRuleMoveInput,
  type ArchUnitRuleMoveLink,
} from '../src/archunit-module-rule-move.js';
import { normalizeJunit } from '../src/junit.js';
import { NormalizationError } from '../src/sarif.js';

const beforeScope = { installationId: 10, repositoryId: 20, headSha: 'a'.repeat(40) };
const afterScope = { installationId: 10, repositoryId: 20, headSha: 'b'.repeat(40) };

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

function testCase(
  classname: string,
  name: string,
  outcome: 'failed' | 'passed' | 'skipped' | 'error' = 'failed',
): string {
  if (outcome === 'passed') return `<testcase classname="${classname}" name="${name}"/>`;
  if (outcome === 'skipped') {
    return `<testcase classname="${classname}" name="${name}"><skipped message="disabled"/></testcase>`;
  }
  if (outcome === 'error') {
    return `<testcase classname="${classname}" name="${name}"><error message="boom"/></testcase>`;
  }
  return `<testcase classname="${classname}" name="${name}"><failure message="layer violation"/></testcase>`;
}

function attributed(
  scope: typeof beforeScope,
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

const defaultLink: ArchUnitRuleMoveLink = {
  linkId: 'link-1',
  before: { module: 'orders', classname: 'com.example.OrdersArchTest', name: 'layers' },
  after: { module: 'billing', classname: 'com.example.BillingArchTest', name: 'layers' },
};

function makeInput(overrides: Partial<ArchUnitRuleMoveInput> = {}): ArchUnitRuleMoveInput {
  return {
    before: {
      scope: beforeScope,
      complete: true,
      reports: [
        attributed(
          beforeScope,
          'orders',
          'before-orders-1',
          testCase('com.example.OrdersArchTest', 'layers', 'failed'),
        ),
      ],
    },
    after: {
      scope: afterScope,
      complete: true,
      reports: [
        attributed(
          afterScope,
          'billing',
          'after-billing-1',
          testCase('com.example.BillingArchTest', 'layers', 'failed'),
        ),
      ],
    },
    links: [defaultLink],
    ...overrides,
  };
}

describe('reconcileArchUnitModuleRuleMoves', () => {
  it('keeps a previously matched failure supported after a caller-confirmed move and class rename', () => {
    const result = reconcileArchUnitModuleRuleMoves(makeInput());
    expect(result.summary).toEqual({
      total: 1,
      stillSupported: 1,
      resolvedAtTarget: 0,
      newTargetFailure: 0,
      missingTargetEvidence: 0,
      unknownTargetEvidence: 0,
      notSupported: 0,
    });
    expect(result.results[0]).toMatchObject({
      linkId: 'link-1',
      priorMatched: true,
      remainsSupported: true,
      currentEvidenceLevel: 'test_reproduced',
      status: 'still_supported',
    });
    expect(result.results[0]?.beforeAssessment.matchedArtifactIds).toEqual(['before-orders-1']);
    expect(result.results[0]?.afterAssessment.matchedArtifactIds).toEqual(['after-billing-1']);
    expect(result.results[0]?.diagnostics.map((d) => d.code)).toEqual([
      'prior_failure_contextual_only',
      'target_failure_verified',
    ]);
  });

  it('does not keep support when the old module still fails after the new module passes', () => {
    const result = reconcileArchUnitModuleRuleMoves(
      makeInput({
        after: {
          scope: afterScope,
          complete: true,
          reports: [
            attributed(
              afterScope,
              'orders',
              'after-orders-1',
              testCase('com.example.OrdersArchTest', 'layers', 'failed'),
            ),
            attributed(
              afterScope,
              'billing',
              'after-billing-1',
              testCase('com.example.BillingArchTest', 'layers', 'passed'),
            ),
          ],
        },
      }),
    );

    expect(result.results[0]).toMatchObject({
      linkId: 'link-1',
      priorMatched: true,
      remainsSupported: false,
      currentEvidenceLevel: null,
      status: 'resolved_at_target',
    });
    expect(result.results[0]?.priorRuleAtAfter?.state).toBe('matched');
    expect(result.results[0]?.diagnostics.map((d) => d.code)).toEqual([
      'prior_failure_contextual_only',
      'target_unmatched_or_ambiguous',
      'legacy_rule_still_failing_at_after',
    ]);
  });

  it('supports a new module failing alone without requiring a prior failure', () => {
    const result = reconcileArchUnitModuleRuleMoves(
      makeInput({
        before: {
          scope: beforeScope,
          complete: true,
          reports: [
            attributed(
              beforeScope,
              'orders',
              'before-orders-1',
              testCase('com.example.OrdersArchTest', 'layers', 'passed'),
            ),
          ],
        },
      }),
    );

    expect(result.results[0]).toMatchObject({
      priorMatched: false,
      remainsSupported: false,
      currentEvidenceLevel: 'test_reproduced',
      status: 'new_target_failure',
    });
    expect(result.summary.newTargetFailure).toBe(1);
    expect(result.results[0]?.diagnostics.map((d) => d.code)).toEqual(['target_failure_verified']);
  });

  it('treats duplicate target test identities in after reports as ambiguous and unsupported', () => {
    const result = reconcileArchUnitModuleRuleMoves(
      makeInput({
        after: {
          scope: afterScope,
          complete: true,
          reports: [
            attributed(
              afterScope,
              'billing',
              'after-billing-1',
              testCase('com.example.BillingArchTest', 'layers', 'failed'),
            ),
            attributed(
              afterScope,
              'billing',
              'after-billing-2',
              testCase('com.example.BillingArchTest', 'layers', 'failed'),
            ),
          ],
        },
      }),
    );

    expect(result.results[0]).toMatchObject({
      priorMatched: true,
      remainsSupported: false,
      currentEvidenceLevel: null,
      status: 'resolved_at_target',
    });
    expect(result.results[0]?.afterAssessment).toMatchObject({
      state: 'unmatched',
      evidenceLevel: null,
      matchedArtifactIds: [],
    });
  });

  it('rejects duplicate target identities across caller-supplied links', () => {
    expect(() =>
      reconcileArchUnitModuleRuleMoves(
        makeInput({
          links: [
            defaultLink,
            {
              linkId: 'link-2',
              before: {
                module: 'shipping',
                classname: 'com.example.ShippingArchTest',
                name: 'layers',
              },
              after: defaultLink.after,
            },
          ],
        }),
      ),
    ).toThrow(NormalizationError);
  });

  it('rejects stale report scope on either side even when links are empty', () => {
    const staleAfter = makeInput({
      after: {
        scope: afterScope,
        complete: true,
        reports: [
          attributed(
            afterScope,
            'billing',
            'after-stale',
            testCase('com.example.BillingArchTest', 'layers', 'failed'),
            { headSha: beforeScope.headSha },
          ),
        ],
      },
      links: [],
    });
    expect(() => reconcileArchUnitModuleRuleMoves(staleAfter)).toThrow(NormalizationError);

    const staleBefore = makeInput({
      before: {
        scope: beforeScope,
        complete: true,
        reports: [
          attributed(
            beforeScope,
            'orders',
            'before-stale',
            testCase('com.example.OrdersArchTest', 'layers', 'failed'),
            { repositoryId: 999 },
          ),
        ],
      },
    });
    expect(() => reconcileArchUnitModuleRuleMoves(staleBefore)).toThrow(NormalizationError);
  });

  it('reports missing target artifacts distinctly while keeping prior failures contextual', () => {
    const result = reconcileArchUnitModuleRuleMoves(
      makeInput({
        after: {
          scope: afterScope,
          complete: true,
          reports: [
            attributed(
              afterScope,
              'orders',
              'after-orders-only',
              testCase('com.example.OrdersArchTest', 'layers', 'passed'),
            ),
          ],
        },
      }),
    );

    expect(result.results[0]).toMatchObject({
      priorMatched: true,
      remainsSupported: false,
      currentEvidenceLevel: null,
      status: 'missing_target_evidence',
    });
    expect(result.results[0]?.afterAssessment.state).toBe('absent');
    expect(result.results[0]?.diagnostics.map((d) => d.code)).toEqual([
      'prior_failure_contextual_only',
      'missing_target_artifacts',
    ]);
  });

  it('handles partial inventories without promoting from prior failures', () => {
    const partialAfter = reconcileArchUnitModuleRuleMoves(
      makeInput({
        after: {
          scope: afterScope,
          complete: false,
          reports: [
            attributed(
              afterScope,
              'billing',
              'after-billing-partial',
              testCase('com.example.BillingArchTest', 'layers', 'failed'),
            ),
          ],
        },
      }),
    );
    expect(partialAfter.results[0]).toMatchObject({
      priorMatched: true,
      remainsSupported: false,
      currentEvidenceLevel: null,
      status: 'unknown_target_evidence',
    });
    expect(partialAfter.results[0]?.diagnostics.map((d) => d.code)).toEqual([
      'prior_failure_contextual_only',
      'partial_after_inventory',
    ]);

    const partialBefore = reconcileArchUnitModuleRuleMoves(
      makeInput({
        before: {
          scope: beforeScope,
          complete: false,
          reports: [
            attributed(
              beforeScope,
              'orders',
              'before-orders-partial',
              testCase('com.example.OrdersArchTest', 'layers', 'failed'),
            ),
          ],
        },
      }),
    );
    expect(partialBefore.results[0]).toMatchObject({
      priorMatched: false,
      remainsSupported: false,
      currentEvidenceLevel: 'test_reproduced',
      status: 'new_target_failure',
    });
    expect(partialBefore.results[0]?.diagnostics.map((d) => d.code)).toEqual([
      'partial_before_inventory',
      'target_failure_verified',
    ]);
  });

  it('orders results deterministically by linkId and rejects duplicate linkId or oversized link lists', () => {
    const linkB: ArchUnitRuleMoveLink = {
      linkId: 'link-b',
      before: { module: 'orders', classname: 'com.example.OrdersArchTest', name: 'layers' },
      after: { module: 'billing', classname: 'com.example.BillingArchTest', name: 'layers' },
    };
    const linkA: ArchUnitRuleMoveLink = {
      linkId: 'link-a',
      before: { module: 'core', classname: 'com.example.CoreArchTest', name: 'cycles' },
      after: { module: 'shared', classname: 'com.example.SharedArchTest', name: 'cycles' },
    };
    const result = reconcileArchUnitModuleRuleMoves(
      makeInput({
        links: [linkB, linkA],
      }),
    );
    expect(result.results.map((r) => r.linkId)).toEqual(['link-a', 'link-b']);

    expect(() =>
      reconcileArchUnitModuleRuleMoves(makeInput({ links: [linkA, { ...linkA }] })),
    ).toThrow(NormalizationError);

    const tooMany = Array.from({ length: 201 }, (_, i) => ({
      linkId: `link-${i}`,
      before: { module: 'm1', classname: 'C', name: `t${i}` },
      after: { module: 'm2', classname: 'C', name: `t${i}` },
    }));
    expect(() => reconcileArchUnitModuleRuleMoves(makeInput({ links: tooMany }))).toThrow(
      NormalizationError,
    );
  });

  it('does not infer renames when no caller-confirmed link maps the renamed class', () => {
    const result = reconcileArchUnitModuleRuleMoves(
      makeInput({
        links: [
          {
            linkId: 'same-name',
            before: { module: 'orders', classname: 'com.example.OrdersArchTest', name: 'layers' },
            after: { module: 'billing', classname: 'com.example.OrdersArchTest', name: 'layers' },
          },
        ],
      }),
    );
    expect(result.results[0]).toMatchObject({
      priorMatched: true,
      remainsSupported: false,
      currentEvidenceLevel: null,
      status: 'resolved_at_target',
    });
  });
});
