import { describe, expect, it } from 'vitest';
import { pairInfraCiExecutions } from '../src/infra-execution-pairing.js';

const scope = {
  tenantId: 'tenant-1',
  installationId: 7,
  repositoryId: 9,
  headSha: 'a'.repeat(40),
};
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const expected = [
  { ...scope, executionId: 'tf-validate', tool: 'terraform-validate' as const, workspace: 'prod' },
  { ...scope, executionId: 'tofu-plan', tool: 'opentofu-plan' as const, workspace: 'staging' },
];
const results = [
  { ...expected[0], status: 'invalid' as const },
  { ...expected[1], status: 'changes' as const, changedResources: 1 },
];
const association = {
  ...scope,
  executionId: 'tf-validate',
  findingId: finding.id,
  workspace: 'prod',
  trusted: true,
  reproduction: {
    ...scope,
    executionId: 'tf-validate',
    findingId: finding.id,
    workspace: 'prod',
    verified: true,
    method: 'test' as const,
  },
};
const base = {
  scope,
  finding,
  expected: { state: 'present' as const, executions: expected },
  results,
  associations: [association],
};

describe('internal Infra CI execution pairing', () => {
  it('forwards only scope, execution, tool and workspace matched associations', () => {
    const output = pairInfraCiExecutions(base);
    expect(output.evidenceLevel).toBe('test_reproduced');
    expect(output.evidenceRefs).toEqual(['tf-validate']);
    expect(output.results).toHaveLength(2);
  });

  it('rejects swapped tools, workspaces, scopes and ambiguous duplicate identities', () => {
    const badCases = [
      { results: [{ ...results[0], tool: 'opentofu-validate' }, results[1]] },
      { results: [{ ...results[0], workspace: 'staging' }, results[1]] },
      { results: [{ ...results[0], repositoryId: 10 }, results[1]] },
      {
        expected: {
          state: 'present',
          executions: [expected[0], { ...expected[0], executionId: 'other' }],
        },
      },
      { results: [...results, results[0]] },
    ];
    for (const change of badCases) {
      expect(() => pairInfraCiExecutions({ ...base, ...change })).toThrow(
        'Invalid Infra CI execution pairing',
      );
    }
  });

  it('keeps identical tool/resource observations isolated by workspace', () => {
    const workspaceExecutions = [
      {
        ...expected[0],
        executionId: 'plan-prod',
        tool: 'terraform-plan' as const,
        workspace: 'prod',
      },
      {
        ...expected[0],
        executionId: 'plan-stage',
        tool: 'terraform-plan' as const,
        workspace: 'staging',
      },
    ];
    const output = pairInfraCiExecutions({
      ...base,
      expected: { state: 'present', executions: workspaceExecutions },
      results: workspaceExecutions.map((execution) => ({
        ...execution,
        status: 'changes' as const,
      })),
      associations: [
        {
          ...association,
          executionId: 'plan-stage',
          workspace: 'staging',
          reproduction: {
            ...association.reproduction,
            executionId: 'plan-stage',
            workspace: 'staging',
          },
        },
      ],
    });
    expect(output.evidenceRefs).toEqual(['plan-stage']);
  });

  it('does not treat an ordinary plan with changes as reproduction', () => {
    const output = pairInfraCiExecutions({
      ...base,
      associations: [],
    });
    expect(output.evidenceLevel).toBe('static_tool');
    expect(output.evidenceRefs).toEqual([]);
  });

  it('rejects validation and plan statuses in the wrong phase', () => {
    expect(() =>
      pairInfraCiExecutions({
        ...base,
        results: [{ ...results[0], status: 'changes' }, results[1]],
      }),
    ).toThrow('Invalid Infra CI execution pairing');
    expect(() =>
      pairInfraCiExecutions({
        ...base,
        results: [results[0], { ...results[1], status: 'invalid' }],
      }),
    ).toThrow('Invalid Infra CI execution pairing');
  });

  it('distinguishes absent expectations, partial execution sets and a complete empty inventory', () => {
    const absent = pairInfraCiExecutions({
      ...base,
      expected: { state: 'absent' },
      results: [],
      associations: [],
    });
    expect(absent.summary).toMatch(/incomplete/);
    const partial = pairInfraCiExecutions({ ...base, results: [results[0]], associations: [] });
    expect(partial.summary).toMatch(/incomplete/);
    const empty = pairInfraCiExecutions({
      ...base,
      expected: { state: 'present', executions: [] },
      results: [],
      associations: [],
    });
    expect(empty.summary).toMatch(/No CI evidence/);
  });

  it('admits an explicitly attested matching validation failure', () => {
    expect(pairInfraCiExecutions(base).evidenceRefs).toEqual(['tf-validate']);
  });

  it('is stable when expected executions and result input order change', () => {
    const reversed = pairInfraCiExecutions({
      ...base,
      expected: { state: 'present', executions: [...expected].reverse() },
      results: [...results].reverse(),
    });
    expect(reversed).toEqual(pairInfraCiExecutions(base));
  });
});
