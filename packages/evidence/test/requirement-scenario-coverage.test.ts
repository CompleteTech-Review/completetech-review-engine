import { describe, expect, it } from 'vitest';
import { correlateRequirementScenarioCoverage } from '../src/requirement-scenario-coverage.js';

const scenario = {
  path: 'features/orders.feature',
  line: 12,
  name: 'places an order',
  references: [{ kind: 'issue' as const, identifier: 'acme/shop#42' }],
};

describe('requirement scenario coverage', () => {
  it('keeps an authorized requirement with no scenario in a complete inventory', () => {
    const result = correlateRequirementScenarioCoverage({
      scenarios: [],
      authorizedTargets: [{ kind: 'project_requirement', identifier: 'acme/roadmap/REQ-7' }],
      inventoryComplete: true,
    });
    expect(result.targets).toEqual([
      expect.objectContaining({
        kind: 'project_requirement',
        identifier: 'acme/roadmap/REQ-7',
        status: 'unreferenced',
        scenarios: [],
      }),
    ]);
  });

  it('deduplicates repeated tags and scenario locations while keeping inferred evidence', () => {
    const duplicated = {
      ...scenario,
      references: [...scenario.references, ...scenario.references],
    };
    const result = correlateRequirementScenarioCoverage({
      scenarios: [duplicated, duplicated],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/shop#42' }],
      inventoryComplete: true,
    });
    expect(result.targets[0]).toMatchObject({
      status: 'referenced',
      scenarios: [
        {
          path: scenario.path,
          line: scenario.line,
          scenario: scenario.name,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('uses unknown when the scenario inventory is partial', () => {
    const result = correlateRequirementScenarioCoverage({
      scenarios: [],
      authorizedTargets: [{ kind: 'issue', identifier: 'acme/shop#42' }],
      inventoryComplete: false,
    });
    expect(result.targets[0]).toMatchObject({ status: 'unknown', scenarios: [] });
  });

  it('omits caller fields outside the authorized target projection', () => {
    const referencedTarget = {
      kind: 'issue' as const,
      identifier: 'acme/shop#42',
      body: 'PRIVATE SOURCE BODY',
    };
    const unreferencedTarget = {
      kind: 'issue' as const,
      identifier: 'acme/shop#43',
      body: 'PRIVATE SOURCE BODY',
    };
    const result = correlateRequirementScenarioCoverage({
      scenarios: [scenario],
      authorizedTargets: [referencedTarget, unreferencedTarget],
      inventoryComplete: true,
    });
    expect(result.targets).toEqual([
      {
        kind: 'issue',
        identifier: 'acme/shop#42',
        status: 'referenced',
        scenarios: [
          {
            path: scenario.path,
            line: scenario.line,
            scenario: scenario.name,
            evidenceLevel: 'model_inferred',
          },
        ],
      },
      {
        kind: 'issue',
        identifier: 'acme/shop#43',
        status: 'unreferenced',
        scenarios: [],
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('PRIVATE SOURCE BODY');
  });

  it('keeps conflicting sources ambiguous when no scenario references them', () => {
    const result = correlateRequirementScenarioCoverage({
      scenarios: [],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42', source: 'linked-issue' },
        { kind: 'issue', identifier: 'acme/shop#42', source: 'project-field' },
      ],
      inventoryComplete: true,
    });
    expect(result.targets).toHaveLength(2);
    expect(result.targets.every((target) => target.status === 'ambiguous')).toBe(true);
    expect(result.targets[0]?.candidates).toEqual([
      { kind: 'issue', identifier: 'acme/shop#42', source: 'linked-issue' },
      { kind: 'issue', identifier: 'acme/shop#42', source: 'project-field' },
    ]);
  });

  it('preserves ambiguity when authorized sources conflict', () => {
    const result = correlateRequirementScenarioCoverage({
      scenarios: [scenario],
      authorizedTargets: [
        { kind: 'issue', identifier: 'acme/shop#42', source: 'linked-issue' },
        { kind: 'issue', identifier: 'acme/shop#42', source: 'project-field' },
      ],
      inventoryComplete: true,
    });
    expect(result.targets).toHaveLength(2);
    expect(result.targets.every((target) => target.status === 'ambiguous')).toBe(true);
    expect(result.targets[0]?.candidates).toHaveLength(2);
  });

  it('keeps issue and project requirement namespaces distinct for equal identifiers', () => {
    const identifier = 'acme/shop#42';
    const result = correlateRequirementScenarioCoverage({
      scenarios: [
        {
          ...scenario,
          references: [
            { kind: 'issue', identifier },
            { kind: 'project_requirement', identifier },
          ],
        },
      ],
      authorizedTargets: [
        { kind: 'project_requirement', identifier },
        { kind: 'issue', identifier },
      ],
      inventoryComplete: true,
    });
    expect(
      result.targets.map(({ kind, status, scenarios }) => [kind, status, scenarios.length]),
    ).toEqual([
      ['issue', 'referenced', 1],
      ['project_requirement', 'referenced', 1],
    ]);
  });
});
