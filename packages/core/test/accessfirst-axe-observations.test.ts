import { describe, expect, it } from 'vitest';
import {
  evaluateAccessFirstAxeObservations,
  type AccessFirstAxeReport,
} from '../src/access-first-axe-observations.js';

const scope = { installationId: 3, repositoryId: 8, headSha: 'c'.repeat(40) };
const finding = {
  ...scope,
  rule: 'button-name',
  target: 'src/Button.tsx:button#save',
  findingType: 'focus' as const,
  evidenceLevel: 'model_inferred' as const,
  evidence: { source: 'model' as const, tier: 0 as const },
};
const trust = { scope, source: 'test' as const, tier: 1 as const, execution: 'completed' as const };
const report = {
  violations: [{ id: 'button-name', nodes: [{ targets: ['#save'] }, { targets: ['#cancel'] }] }],
  passes: [],
  incomplete: [],
};
const mappings = [
  { axeTarget: '#save', findingTarget: finding.target },
  { axeTarget: '#cancel', findingTarget: 'src/Button.tsx:button#cancel' },
];

describe('AccessFirst sanitized axe observations', () => {
  it('maps multiple nodes by exact target and promotes only confirmed eligible failures', () => {
    const result = evaluateAccessFirstAxeObservations(finding, report, trust, mappings);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidence).toEqual({ source: 'test', tier: 1 });
    expect(result.observations).toEqual({
      violations: 2,
      mappedViolations: 1,
      passes: 0,
      incomplete: 0,
    });
    expect(result.card).toContain('mapped violation');
    expect(result.summary).toBe(result.card);
  });

  it('preserves target boundaries and refuses ambiguous mappings', () => {
    const result = evaluateAccessFirstAxeObservations(
      finding,
      {
        violations: [{ id: 'button-name', nodes: [{ targets: ['#save-more'] }] }],
        passes: [],
        incomplete: [],
      },
      trust,
      [{ axeTarget: '#save', findingTarget: finding.target }],
    );
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.card).toContain('none mapped');
    expect(() =>
      evaluateAccessFirstAxeObservations(finding, report, trust, [
        ...mappings,
        { axeTarget: '#save', findingTarget: 'src/Other.tsx:button#save' },
      ]),
    ).toThrow('Ambiguous AccessFirst axe target mapping');
  });

  it('rejects stale trusted heads and skipped executions do not promote', () => {
    expect(() =>
      evaluateAccessFirstAxeObservations(
        finding,
        report,
        {
          ...trust,
          scope: { ...scope, headSha: 'd'.repeat(40) },
        },
        mappings,
      ),
    ).toThrow('AccessFirst axe scope mismatch');
    const skipped = evaluateAccessFirstAxeObservations(
      finding,
      report,
      {
        ...trust,
        execution: 'skipped',
      },
      mappings,
    );
    expect(skipped.evidenceLevel).toBe('model_inferred');
    expect(skipped.card).toContain('skipped');
    expect(skipped.summary).toBe(skipped.card);
  });

  it('separates incomplete checks, passes and absent observations from confirmed failures', () => {
    const cases: Array<[AccessFirstAxeReport, string]> = [
      [
        {
          violations: [],
          passes: [],
          incomplete: [{ id: 'button-name', nodes: [{ targets: ['#save'] }] }],
        },
        'incomplete',
      ],
      [
        {
          violations: [],
          passes: [{ id: 'button-name', nodes: [{ targets: ['#save'] }] }],
          incomplete: [],
        },
        'passing nodes',
      ],
      [{ violations: [], passes: [], incomplete: [] }, 'no node observations'],
    ] as const;
    for (const [input, expected] of cases) {
      const result = evaluateAccessFirstAxeObservations(finding, input, trust, mappings);
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.card).toContain(expected);
      expect(result.summary).toBe(result.card);
    }
  });

  it('keeps semantics and ARIA at their existing promotion ceiling', () => {
    for (const findingType of ['semantics', 'aria'] as const) {
      const result = evaluateAccessFirstAxeObservations(
        { ...finding, findingType },
        report,
        trust,
        mappings,
      );
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.evidence).toEqual(finding.evidence);
    }
  });

  it('bounds and strictly validates the decoded subset', () => {
    expect(() =>
      evaluateAccessFirstAxeObservations(
        finding,
        {
          ...report,
          unexpected: '<button>',
        } as never,
        trust,
        mappings,
      ),
    ).toThrow();
    expect(() =>
      evaluateAccessFirstAxeObservations(
        finding,
        {
          ...report,
          violations: [
            { id: 'button-name', nodes: [{ targets: ['#save', '#save'] }], html: '<button>' },
          ],
        } as never,
        trust,
        mappings,
      ),
    ).toThrow();
  });
});
