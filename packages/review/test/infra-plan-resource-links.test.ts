import { describe, expect, it } from 'vitest';
import { assessInfraPlanResourceLinks } from '../src/infra-plan-resource-links.js';

const scope = { tenantId: 'tenant-1', installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const base = {
  scope,
  finding,
  plan: {
    ...scope,
    tool: 'terraform-plan' as const,
    complete: true,
    observations: [
      {
        address: 'module.new.aws_instance.web["blue"]',
        change: 'update' as const,
        observationRef: 'plan-1',
      },
      {
        address: 'module.new.aws_instance.web["green"]',
        change: 'create' as const,
        observationRef: 'plan-2',
      },
    ],
  },
  links: [
    {
      ...scope,
      findingId: finding.id,
      address: 'module.new.aws_instance.web["blue"]',
      outcome: 'reproduced' as const,
      independentlyVerified: true,
      evidenceRef: 'verified-1',
    },
  ],
};

describe('InfraSentry plan resource links', () => {
  it('correlates an exact address across a module move without merging indexed instances', () => {
    const result = assessInfraPlanResourceLinks({
      ...base,
      plan: {
        ...base.plan,
        observations: [
          {
            address: 'module.old.aws_instance.web["blue"]',
            change: 'delete',
            observationRef: 'old',
          },
          ...base.plan.observations,
        ],
      },
    });
    expect(result.links).toEqual([
      {
        address: 'module.new.aws_instance.web["blue"]',
        observationRefs: ['plan-1'],
        evidenceRefs: ['verified-1'],
      },
    ]);
    expect(result.links[0]?.address).not.toBe('module.old.aws_instance.web["blue"]');
    expect(result.links[0]?.address).not.toBe('module.new.aws_instance.web["green"]');
    expect(result.evidenceLevel).toBe('test_reproduced');
  });

  it('does not promote from a plan observation without verified reproduced support', () => {
    for (const link of [
      { ...base.links[0]!, independentlyVerified: false },
      { ...base.links[0]!, outcome: 'passed' as const },
    ]) {
      const result = assessInfraPlanResourceLinks({ ...base, links: [link] });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.links[0]?.evidenceRefs).toEqual([]);
    }
    const misaddressed = assessInfraPlanResourceLinks({
      ...base,
      links: [{ ...base.links[0]!, address: 'module.new.aws_instance.web' }],
    });
    expect(misaddressed.evidenceLevel).toBe('static_tool');
    expect(misaddressed.links).toEqual([]);
    const planOnly = assessInfraPlanResourceLinks({ ...base, links: [] });
    expect(planOnly.evidenceLevel).toBe('static_tool');
  });

  it('does not promote stale plans and reports incomplete collection', () => {
    const stale = assessInfraPlanResourceLinks({
      ...base,
      plan: { ...base.plan, headSha: 'b'.repeat(40) },
    });
    expect(stale.evidenceLevel).toBe('static_tool');
    expect(stale.links).toEqual([]);
    expect(stale.summary).toMatch(/stale/i);

    const incomplete = assessInfraPlanResourceLinks({
      ...base,
      plan: { ...base.plan, complete: false },
    });
    expect(incomplete.summary).toMatch(/incomplete/i);
  });

  it('checks tenant, installation, repository and head at every boundary', () => {
    for (const key of ['tenantId', 'installationId', 'repositoryId', 'headSha'] as const) {
      const altered = key === 'headSha' ? 'b'.repeat(40) : key === 'tenantId' ? 'tenant-2' : 9;
      if (key === 'headSha') {
        expect(
          assessInfraPlanResourceLinks({
            ...base,
            plan: { ...base.plan, headSha: altered as string },
          }).links,
        ).toEqual([]);
        expect(
          assessInfraPlanResourceLinks({
            ...base,
            links: [{ ...base.links[0]!, headSha: altered as string }],
          }).evidenceLevel,
        ).toBe('static_tool');
      } else {
        expect(() =>
          assessInfraPlanResourceLinks({
            ...base,
            plan: { ...base.plan, [key]: altered },
          }),
        ).toThrow();
        expect(() =>
          assessInfraPlanResourceLinks({
            ...base,
            links: [{ ...base.links[0]!, [key]: altered }],
          }),
        ).toThrow();
      }
    }
  });

  it('rejects raw before and after values and keeps fixture canaries out of errors and output', () => {
    const canary = 'PLAN_CANARY_secret_fixture_value';
    const bad = {
      ...base,
      plan: {
        ...base.plan,
        observations: [
          {
            address: 'aws_s3_bucket.x',
            change: 'update',
            observationRef: 'x',
            before: { secret: canary },
            after: {},
          },
        ],
      },
    };
    let error = '';
    try {
      assessInfraPlanResourceLinks(bad);
    } catch (cause) {
      error = String(cause);
    }
    expect(error).not.toContain(canary);
    expect(JSON.stringify(assessInfraPlanResourceLinks(base))).not.toContain(canary);
    expect(() =>
      assessInfraPlanResourceLinks({
        ...base,
        plan: {
          ...base.plan,
          observations: [
            {
              address: 'aws_s3_bucket.x',
              change: 'update',
              observationRef: 'x',
              before: {},
              after: {},
            },
          ],
        },
      }),
    ).toThrow();
  });

  it('rejects non-finite resource addresses and oversized collections', () => {
    expect(() =>
      assessInfraPlanResourceLinks({
        ...base,
        plan: {
          ...base.plan,
          observations: [{ address: '', change: 'create', observationRef: 'x' }],
        },
      }),
    ).toThrow();
    expect(() =>
      assessInfraPlanResourceLinks({ ...base, links: Array(1001).fill(base.links[0]) }),
    ).toThrow();
  });
});
