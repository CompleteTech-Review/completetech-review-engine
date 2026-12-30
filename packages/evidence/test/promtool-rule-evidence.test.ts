import { describe, expect, it } from 'vitest';
import { projectPromtoolRuleEvidence } from '../src/promtool-rule-evidence.js';

const headSha = 'a'.repeat(40);
const inventory = { headSha, complete: true, paths: ['rules/api.yml', 'rules/worker.yml'] };
const invocation = {
  headSha,
  status: 'executed' as const,
  toolVersion: '2.54.0',
  files: [
    {
      path: 'rules/api.yml',
      diagnostics: [
        { rule: 'HighLatency', message: 'synthetic rule error', location: { line: 8, column: 3 } },
      ],
    },
    { path: 'rules/worker.yml', diagnostics: [] },
  ],
};
const project = (patch: object = {}) =>
  projectPromtoolRuleEvidence({ headSha, inventory, invocation, ...patch } as never);

describe('promtool rule evidence projection', () => {
  it('projects diagnostics and a clean checked file against the independent inventory', () => {
    expect(project()).toEqual({
      validatorVersion: '1.0.0',
      headSha,
      toolVersion: '2.54.0',
      status: 'complete',
      inventoryComplete: true,
      files: [
        {
          path: 'rules/api.yml',
          status: 'checked',
          diagnostics: [
            {
              rule: 'HighLatency',
              message: 'synthetic rule error',
              location: { line: 8, column: 3 },
            },
          ],
          evidenceLevel: 'static_tool',
        },
        {
          path: 'rules/worker.yml',
          status: 'checked',
          diagnostics: [],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('distinguishes skipped, failed and executed-with-no-output invocations', () => {
    for (const status of ['skipped', 'failed'] as const) {
      const result = project({ invocation: { headSha, status, files: [] } });
      expect(result.status).toBe(status);
      expect(result.files.every((file) => file.status === 'not-run')).toBe(true);
      expect(result.files.every((file) => file.evidenceLevel === 'model_inferred')).toBe(true);
    }
    const noOutput = project({ invocation: { ...invocation, files: [] } });
    expect(noOutput.status).toBe('missing-output');
    expect(noOutput.files.every((file) => file.status === 'missing-output')).toBe(true);
  });

  it('marks missing files and partial inventories incomplete while retaining checked evidence', () => {
    const missing = project({
      inventory: { ...inventory, paths: [...inventory.paths, 'rules/alerts.yml'] },
    });
    expect(missing.status).toBe('incomplete');
    expect(missing.files.find((file) => file.path === 'rules/alerts.yml')).toMatchObject({
      status: 'missing-output',
      evidenceLevel: 'model_inferred',
    });
    const partialInventory = project({ inventory: { ...inventory, complete: false } });
    expect(partialInventory.status).toBe('incomplete');
    expect(partialInventory.files.every((file) => file.status === 'checked')).toBe(true);
  });

  it('flags conflicting duplicate results but deduplicates identical results', () => {
    const same = { ...invocation.files[0]!, diagnostics: [...invocation.files[0]!.diagnostics] };
    expect(
      project({ invocation: { ...invocation, files: [...invocation.files, same] } }).files[0],
    ).toMatchObject({ status: 'checked' });
    const conflict = { ...same, diagnostics: [] };
    expect(
      project({ invocation: { ...invocation, files: [...invocation.files, conflict] } }).files[0],
    ).toMatchObject({ status: 'conflict', diagnostics: [], evidenceLevel: 'model_inferred' });
  });

  it('deduplicates equivalent diagnostic locations regardless of property order', () => {
    const reordered = {
      path: 'rules/api.yml',
      diagnostics: [
        {
          rule: 'HighLatency',
          message: 'synthetic rule error',
          location: { column: 3, line: 8 },
        },
      ],
    };
    const result = project({
      invocation: { ...invocation, files: [...invocation.files, reordered] },
    });

    expect(result.status).toBe('complete');
    expect(result.files[0]).toMatchObject({
      status: 'checked',
      diagnostics: invocation.files[0]!.diagnostics,
    });
  });

  it('keeps same basenames distinct by full repository path', () => {
    const result = project({
      inventory: {
        headSha,
        complete: true,
        paths: ['alerts/team-a/rules.yml', 'alerts/team-b/rules.yml'],
      },
      invocation: {
        ...invocation,
        files: [
          { path: 'alerts/team-a/rules.yml', diagnostics: [] },
          {
            path: 'alerts/team-b/rules.yml',
            diagnostics: [{ rule: 'BadExpr', message: 'bad expression' }],
          },
        ],
      },
    });
    expect(result.files.map(({ path, diagnostics }) => [path, diagnostics.length])).toEqual([
      ['alerts/team-a/rules.yml', 0],
      ['alerts/team-b/rules.yml', 1],
    ]);
  });

  it('rejects stale heads, unsafe or un-inventoried paths, malformed diagnostics and excess output', () => {
    expect(() => project({ headSha: 'b'.repeat(40) })).toThrow('invalid normalized input');
    expect(() => project({ invocation: { ...invocation, headSha: 'b'.repeat(40) } })).toThrow(
      'invalid normalized input',
    );
    for (const path of [
      '../rules.yml',
      '/rules.yml',
      'rules//x.yml',
      'rules/./x.yml',
      'rules\\x.yml',
    ])
      expect(() => project({ inventory: { ...inventory, paths: [path] } })).toThrow(
        'invalid normalized input',
      );
    expect(() =>
      project({
        invocation: { ...invocation, files: [{ path: 'elsewhere.yml', diagnostics: [] }] },
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      project({
        invocation: {
          ...invocation,
          files: [
            {
              path: inventory.paths[0],
              diagnostics: Array(1001).fill({ rule: 'R', message: 'x' }),
            },
          ],
        },
      }),
    ).toThrow('invalid normalized input');
  });
});
