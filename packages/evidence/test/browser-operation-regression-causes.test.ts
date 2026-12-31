import { describe, expect, it } from 'vitest';
import { analyzeBrowserOperationRegressionCauses } from '../src/browser-operation-regression-causes.js';

const target = { browser: 'alpha', version: '1' };
const source = { repository: 'repo', revision: 'base', path: 'src/ui.ts', line: 3 };
const usage = (feature: string) => ({ feature, source });
const row = (feature: string, support: 'supported' | 'unsupported' | 'partial') => ({
  feature,
  ...target,
  support,
});
const run = (
  baseRequirements: string[],
  headRequirements: string[],
  baseRows: ReturnType<typeof row>[],
  headRows: ReturnType<typeof row>[],
) =>
  analyzeBrowserOperationRegressionCauses({
    targets: [target],
    base: {
      operations: [{ id: 'save', requirements: baseRequirements.map(usage) }],
      table: { revision: 'base-table', entries: baseRows },
    },
    head: {
      operations: [{ id: 'save', requirements: headRequirements.map(usage) }],
      table: { revision: 'head-table', entries: headRows },
    },
  });
const result = (value: ReturnType<typeof run>) => value.operations[0]!.targets[0]!;

describe('browser operation regression causes', () => {
  it('attributes a new unsupported requirement to the requirement change', () => {
    const item = result(
      run(
        ['old'],
        ['old', 'new'],
        [row('old', 'supported'), row('new', 'unsupported')],
        [row('old', 'supported'), row('new', 'unsupported')],
      ),
    );
    expect(item).toMatchObject({
      cause: 'requirements',
      status: 'regressed',
      combinations: {
        base: 'supported',
        requirementsOnly: 'incompatible',
        tableOnly: 'supported',
        head: 'incompatible',
      },
    });
  });

  it('attributes a support table downgrade independently', () => {
    const item = result(
      run(['old'], ['old'], [row('old', 'supported')], [row('old', 'unsupported')]),
    );
    expect(item.cause).toBe('table');
  });

  it('reports independent effects and a genuine interaction distinctly', () => {
    const independent = result(
      run(
        ['old'],
        ['old', 'new'],
        [row('old', 'supported'), row('new', 'unsupported')],
        [row('old', 'unsupported'), row('new', 'unsupported')],
      ),
    );
    expect(independent.cause).toBe('independent');
    const interaction = result(
      run(
        ['old'],
        ['old', 'new'],
        [row('old', 'supported'), row('new', 'supported')],
        [row('old', 'supported'), row('new', 'unsupported')],
      ),
    );
    expect(interaction).toMatchObject({
      cause: 'interaction',
      combinations: { requirementsOnly: 'supported', tableOnly: 'supported', head: 'incompatible' },
    });
  });

  it('keeps unknown comparisons unresolved, including missing entries and conflicts', () => {
    const missing = result(
      run(['old'], ['old', 'new'], [row('old', 'supported')], [row('old', 'supported')]),
    );
    expect(missing.cause).toBe('uncertain');
    const conflict = analyzeBrowserOperationRegressionCauses({
      targets: [target],
      base: {
        operations: [{ id: 'save', requirements: [usage('old')] }],
        table: { revision: 'b', entries: [row('old', 'supported')] },
      },
      head: {
        operations: [{ id: 'save', requirements: [usage('old')] }],
        table: { revision: 'h', entries: [row('old', 'supported'), row('old', 'unsupported')] },
      },
    });
    expect(conflict.operations[0]!.targets[0]!.combinations.head).toBe('unknown');
    expect(conflict.operations[0]!.targets[0]!.cause).toBe('uncertain');
  });

  it('matches exact targets and operation IDs, independent of input ordering', () => {
    const beta = { browser: 'beta', version: '2' };
    const result = analyzeBrowserOperationRegressionCauses({
      targets: [beta, target],
      base: {
        operations: [
          { id: 'b', requirements: [usage('x')] },
          { id: 'a', requirements: [usage('x')] },
        ],
        table: {
          revision: 'b',
          entries: [row('x', 'supported'), { feature: 'x', ...beta, support: 'supported' }],
        },
      },
      head: {
        operations: [
          { id: 'a', requirements: [usage('x')] },
          { id: 'b', requirements: [usage('x')] },
        ],
        table: {
          revision: 'h',
          entries: [row('x', 'unsupported'), { feature: 'x', ...beta, support: 'supported' }],
        },
      },
    });
    expect(result.operations.map((item) => item.id)).toEqual(['a', 'b']);
    expect(result.operations.map((item) => item.targets.map((t) => t.cause))).toEqual([
      ['none', 'table'],
      ['none', 'table'],
    ]);
    expect(result.provenance.evidenceLevel).toBe('static_tool');
    expect(result.provenance.tableRevisions).toEqual({ base: 'b', head: 'h' });
  });

  it('rejects mismatched retained targets and excessive comparison bounds', () => {
    expect(() =>
      analyzeBrowserOperationRegressionCauses({
        targets: [target],
        base: { operations: [], table: { entries: [] } },
        head: { operations: [], table: { entries: [] } },
      }),
    ).not.toThrow();
    expect(() =>
      analyzeBrowserOperationRegressionCauses({
        targets: [target],
        base: { operations: [{ id: 'a', requirements: [] }], table: { entries: [] } },
        head: { operations: [{ id: 'b', requirements: [] }], table: { entries: [] } },
      }),
    ).toThrow('invalid normalized input');
  });
});
