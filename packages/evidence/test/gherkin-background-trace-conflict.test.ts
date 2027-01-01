import { describe, expect, it } from 'vitest';
import {
  GHERKIN_BACKGROUND_TRACE_CONFLICT_VERSION,
  detectGherkinBackgroundTraceConflicts,
} from '../src/gherkin-background-trace-conflict.js';

const featurePath = 'features/billing.feature';

describe('detectGherkinBackgroundTraceConflicts', () => {
  it('detects a conflict introduced in only one Examples block and excludes raw example values', () => {
    const secretRoleValue = 'super-secret-admin-role-token';
    const viewerValue = 'standard-viewer-role-token';

    const result = detectGherkinBackgroundTraceConflicts({
      features: [
        {
          path: featurePath,
          featureBackground: [
            {
              line: 3,
              phase: 'given',
              subject: 'actor.role',
              value: { kind: 'literal', value: viewerValue },
            },
          ],
          rules: [],
        },
      ],
      outlines: [
        {
          path: featurePath,
          line: 10,
          name: 'Invoice access',
          references: [{ kind: 'issue', identifier: 'org/repo#101' }],
          setup: [
            {
              line: 11,
              phase: 'given',
              subject: 'actor.role',
              value: { kind: 'column', name: 'role' },
            },
          ],
          examples: [
            {
              line: 14,
              name: 'Allowed viewers',
              references: [],
              rows: [{ line: 16, bindings: { role: viewerValue } }],
            },
            {
              line: 19,
              name: 'Conflicting admins',
              references: [{ kind: 'project_requirement', identifier: 'org/repo/CTR-REQ-42' }],
              rows: [{ line: 21, bindings: { role: secretRoleValue } }],
            },
          ],
        },
      ],
      singleValuedSubjects: ['actor.role'],
      linkedTargets: [
        { kind: 'issue', identifier: 'org/repo#101' },
        { kind: 'project_requirement', identifier: 'org/repo/CTR-REQ-42' },
      ],
      inventoryComplete: true,
    });

    expect(result.version).toBe(GHERKIN_BACKGROUND_TRACE_CONFLICT_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.unresolvedBindings).toEqual([]);
    expect(result.ambiguous).toEqual([]);
    expect(result.missing).toEqual([]);
    expect(result.conflicts).toEqual([
      {
        path: featurePath,
        outlineLine: 10,
        examplesLine: 19,
        rowLine: 21,
        scenario: 'Invoice access',
        examplesName: 'Conflicting admins',
        subject: 'actor.role',
        inherited: {
          scope: 'feature_background',
          stepLine: 3,
          valueKind: 'literal',
        },
        concrete: {
          scope: 'scenario_setup',
          stepLine: 11,
          valueKind: 'column',
          column: 'role',
        },
        requirements: [
          { kind: 'issue', identifier: 'org/repo#101' },
          { kind: 'project_requirement', identifier: 'org/repo/CTR-REQ-42' },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secretRoleValue);
    expect(serialized).not.toContain(viewerValue);
  });

  it('ignores identical repeated assignments and undeclared multi-valued subjects', () => {
    const result = detectGherkinBackgroundTraceConflicts({
      features: [
        {
          path: featurePath,
          featureBackground: [
            {
              line: 3,
              phase: 'given',
              subject: 'tenant.id',
              value: { kind: 'literal', value: 'acme' },
            },
            {
              line: 4,
              phase: 'given',
              subject: 'feature.flag',
              value: { kind: 'literal', value: 'flag-a' },
            },
          ],
          rules: [],
        },
      ],
      outlines: [
        {
          path: featurePath,
          line: 8,
          name: 'Repeated setup',
          references: [{ kind: 'issue', identifier: 'org/repo#202' }],
          setup: [
            {
              line: 9,
              phase: 'given',
              subject: 'tenant.id',
              value: { kind: 'column', name: 'tenant' },
            },
            {
              line: 10,
              phase: 'given',
              subject: 'feature.flag',
              value: { kind: 'column', name: 'flag' },
            },
          ],
          examples: [
            {
              line: 12,
              references: [],
              rows: [{ line: 14, bindings: { tenant: 'acme', flag: 'flag-b' } }],
            },
          ],
        },
      ],
      singleValuedSubjects: ['tenant.id'],
      linkedTargets: [{ kind: 'issue', identifier: 'org/repo#202' }],
      inventoryComplete: true,
    });

    expect(result.conflicts).toEqual([]);
    expect(result.unresolvedBindings).toEqual([]);
  });

  it('preserves Feature and Rule scopes and ignores unrelated rule backgrounds', () => {
    const result = detectGherkinBackgroundTraceConflicts({
      features: [
        {
          path: featurePath,
          featureBackground: [
            {
              line: 3,
              phase: 'given',
              subject: 'currency',
              value: { kind: 'literal', value: 'USD' },
            },
          ],
          rules: [
            {
              id: 'rule-eu',
              background: [
                {
                  line: 7,
                  phase: 'given',
                  subject: 'tax.regime',
                  value: { kind: 'literal', value: 'VAT' },
                },
              ],
            },
            {
              id: 'rule-us',
              background: [
                {
                  line: 12,
                  phase: 'given',
                  subject: 'tax.regime',
                  value: { kind: 'literal', value: 'SALES_TAX' },
                },
              ],
            },
          ],
        },
      ],
      outlines: [
        {
          path: featurePath,
          line: 15,
          name: 'EU billing',
          ruleId: 'rule-eu',
          references: [{ kind: 'issue', identifier: 'org/repo#301' }],
          setup: [
            {
              line: 16,
              phase: 'given',
              subject: 'tax.regime',
              value: { kind: 'column', name: 'regime' },
            },
          ],
          examples: [
            {
              line: 18,
              references: [],
              rows: [{ line: 20, bindings: { regime: 'SALES_TAX' } }],
            },
          ],
        },
        {
          path: featurePath,
          line: 25,
          name: 'US billing',
          ruleId: 'rule-us',
          references: [{ kind: 'issue', identifier: 'org/repo#302' }],
          setup: [
            {
              line: 26,
              phase: 'given',
              subject: 'tax.regime',
              value: { kind: 'column', name: 'regime' },
            },
          ],
          examples: [
            {
              line: 28,
              references: [],
              rows: [{ line: 30, bindings: { regime: 'SALES_TAX' } }],
            },
          ],
        },
      ],
      singleValuedSubjects: ['currency', 'tax.regime'],
      linkedTargets: [
        { kind: 'issue', identifier: 'org/repo#301' },
        { kind: 'issue', identifier: 'org/repo#302' },
      ],
      inventoryComplete: true,
    });

    expect(result.conflicts).toHaveLength(1);
    expect(result.conflicts[0]).toMatchObject({
      outlineLine: 15,
      rowLine: 20,
      scenario: 'EU billing',
      subject: 'tax.regime',
      inherited: {
        scope: 'rule_background',
        stepLine: 7,
        valueKind: 'literal',
      },
      concrete: {
        scope: 'scenario_setup',
        stepLine: 16,
        valueKind: 'column',
        column: 'regime',
      },
      requirements: [{ kind: 'issue', identifier: 'org/repo#301' }],
      evidenceLevel: 'model_inferred',
    });
  });

  it('does not treat a later When transition as a conflicting precondition', () => {
    const result = detectGherkinBackgroundTraceConflicts({
      features: [
        {
          path: featurePath,
          featureBackground: [
            {
              line: 3,
              phase: 'given',
              subject: 'invoice.status',
              value: { kind: 'literal', value: 'draft' },
            },
          ],
          rules: [],
        },
      ],
      outlines: [
        {
          path: featurePath,
          line: 8,
          name: 'Finalize invoice',
          references: [{ kind: 'issue', identifier: 'org/repo#401' }],
          setup: [
            {
              line: 9,
              phase: 'when',
              subject: 'invoice.status',
              value: { kind: 'column', name: 'nextStatus' },
            },
          ],
          examples: [
            {
              line: 11,
              references: [],
              rows: [{ line: 13, bindings: { nextStatus: 'issued' } }],
            },
          ],
        },
      ],
      singleValuedSubjects: ['invoice.status'],
      linkedTargets: [{ kind: 'issue', identifier: 'org/repo#401' }],
      inventoryComplete: true,
    });

    expect(result.conflicts).toEqual([]);
    expect(result.unresolvedBindings).toEqual([]);
  });

  it('records missing column bindings without fabricating values or conflicts', () => {
    const result = detectGherkinBackgroundTraceConflicts({
      features: [
        {
          path: featurePath,
          featureBackground: [
            {
              line: 3,
              phase: 'given',
              subject: 'actor.role',
              value: { kind: 'literal', value: 'viewer' },
            },
          ],
          rules: [],
        },
      ],
      outlines: [
        {
          path: featurePath,
          line: 8,
          name: 'Missing binding row',
          references: [{ kind: 'issue', identifier: 'org/repo#501' }],
          setup: [
            {
              line: 9,
              phase: 'given',
              subject: 'actor.role',
              value: { kind: 'column', name: 'role' },
            },
          ],
          examples: [
            {
              line: 11,
              references: [],
              rows: [{ line: 13, bindings: {} }],
            },
          ],
        },
      ],
      singleValuedSubjects: ['actor.role'],
      linkedTargets: [{ kind: 'issue', identifier: 'org/repo#501' }],
      inventoryComplete: true,
    });

    expect(result.conflicts).toEqual([]);
    expect(result.unresolvedBindings).toEqual([
      {
        path: featurePath,
        outlineLine: 8,
        examplesLine: 11,
        rowLine: 13,
        scenario: 'Missing binding row',
        scope: 'scenario_setup',
        stepLine: 9,
        subject: 'actor.role',
        column: 'role',
        reason: 'missing_binding',
      },
    ]);
  });

  it('withholds conflicts for ambiguous keys and unauthorized references', () => {
    const result = detectGherkinBackgroundTraceConflicts({
      features: [
        {
          path: featurePath,
          featureBackground: [
            {
              line: 3,
              phase: 'given',
              subject: 'actor.role',
              value: { kind: 'literal', value: 'viewer' },
            },
          ],
          rules: [],
        },
      ],
      outlines: [
        {
          path: featurePath,
          line: 8,
          name: 'Ambiguous and unauthorized',
          references: [
            { kind: 'issue', identifier: 'org/repo#601' },
            { kind: 'issue', identifier: 'org/repo#602' },
          ],
          setup: [
            {
              line: 9,
              phase: 'given',
              subject: 'actor.role',
              value: { kind: 'column', name: 'role' },
            },
          ],
          examples: [
            {
              line: 11,
              references: [],
              rows: [{ line: 13, bindings: { role: 'admin' } }],
            },
          ],
        },
      ],
      singleValuedSubjects: ['actor.role'],
      linkedTargets: [
        { kind: 'issue', identifier: 'org/repo#601', source: 'tracker-a' },
        { kind: 'issue', identifier: 'org/repo#601', source: 'tracker-b' },
      ],
      inventoryComplete: true,
    });

    expect(result.conflicts).toEqual([]);
    expect(result.ambiguous).toHaveLength(1);
    expect(result.ambiguous[0]).toMatchObject({
      path: featurePath,
      line: 13,
      scenario: 'Ambiguous and unauthorized',
      kind: 'issue',
      identifier: 'org/repo#601',
    });
    expect(result.missing).toEqual([
      {
        path: featurePath,
        line: 13,
        scenario: 'Ambiguous and unauthorized',
        kind: 'issue',
        identifier: 'org/repo#602',
        status: 'missing',
      },
    ]);
  });

  it('rejects unknown ruleId references and invalid inputs', () => {
    expect(() =>
      detectGherkinBackgroundTraceConflicts({
        features: [
          {
            path: featurePath,
            featureBackground: [],
            rules: [],
          },
        ],
        outlines: [
          {
            path: featurePath,
            line: 5,
            name: 'Unknown rule',
            ruleId: 'missing-rule',
            references: [],
            setup: [],
            examples: [],
          },
        ],
        singleValuedSubjects: [],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow('Invalid gherkin background trace conflict input');
  });
});
