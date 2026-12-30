import { describe, expect, it } from 'vitest';
import { correlateRequirementTraceLinks } from '../src/requirement-trace-links.js';

const scenarios = [
  {
    path: 'features/orders.feature',
    line: 12,
    name: 'places an order',
    references: [
      { kind: 'issue' as const, identifier: 'acme/shop#42' },
      { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-7' },
    ],
  },
];

describe('requirement trace links', () => {
  it('resolves exact scoped identifiers and preserves repeated scenario locations', () => {
    const result = correlateRequirementTraceLinks({
      scenarios: [scenarios[0]!, scenarios[0]!],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'issue', identifier: 'other/shop#42' },
        { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-7' },
      ],
      inventoryComplete: true,
    });
    expect(result.resolved).toHaveLength(4);
    expect(result.resolved.map((entry) => [entry.path, entry.line])).toEqual([
      ['features/orders.feature', 12],
      ['features/orders.feature', 12],
      ['features/orders.feature', 12],
      ['features/orders.feature', 12],
    ]);
    expect(result.resolved.every((entry) => entry.evidenceLevel === 'model_inferred')).toBe(true);
  });

  it('deduplicates repeated references and separates conflicting target records', () => {
    const repeated = {
      ...scenarios[0]!,
      references: [scenarios[0]!.references[0]!, scenarios[0]!.references[0]!],
    };
    const result = correlateRequirementTraceLinks({
      scenarios: [repeated],
      linkedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42' },
        { kind: 'issue', identifier: 'acme/shop#42', source: 'project-field' },
      ],
      inventoryComplete: true,
    });
    expect(result.resolved).toEqual([]);
    expect(result.ambiguous).toHaveLength(1);
    expect(result.ambiguous[0]?.candidates).toHaveLength(2);
  });

  it('marks absent targets unknown for partial inventories and missing for complete inventories', () => {
    const input = {
      scenarios,
      linkedTargets: [{ kind: 'issue' as const, identifier: 'other/shop#42' }],
    };
    expect(correlateRequirementTraceLinks({ ...input, inventoryComplete: false }).missing).toEqual([
      expect.objectContaining({ identifier: 'acme/shop#42', status: 'unknown' }),
      expect.objectContaining({ identifier: 'acme/roadmap/REQ-7', status: 'unknown' }),
    ]);
    expect(correlateRequirementTraceLinks({ ...input, inventoryComplete: true }).missing).toEqual([
      expect.objectContaining({ identifier: 'acme/shop#42', status: 'missing' }),
      expect.objectContaining({ identifier: 'acme/roadmap/REQ-7', status: 'missing' }),
    ]);
  });

  it('resolves a corrected link on the next supplied inventory', () => {
    const scenario = {
      ...scenarios[0]!,
      references: [{ kind: 'issue' as const, identifier: 'acme/shop#43' }],
    };
    const result = correlateRequirementTraceLinks({
      scenarios: [scenario],
      linkedTargets: [{ kind: 'issue', identifier: 'acme/shop#43' }],
      inventoryComplete: true,
    });
    expect(result.missing).toEqual([]);
    expect(result.resolved).toEqual([
      expect.objectContaining({
        identifier: 'acme/shop#43',
        path: scenario.path,
        line: scenario.line,
      }),
    ]);
  });

  it('does not return target bodies and bounds or rejects malformed input', () => {
    const result = correlateRequirementTraceLinks({
      scenarios,
      linkedTargets: [
        { kind: 'issue' as const, identifier: 'acme/shop#42' },
        { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-7' },
      ].map((target) => ({ ...target, body: 'PRIVATE SOURCE BODY' })),
      inventoryComplete: true,
    });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(() =>
      correlateRequirementTraceLinks({
        scenarios: Array(10001).fill(scenarios[0]),
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow();
    expect(() =>
      correlateRequirementTraceLinks({
        scenarios: [{ ...scenarios[0]!, path: '../escape' }],
        linkedTargets: [],
        inventoryComplete: true,
      }),
    ).toThrow();
  });
});
