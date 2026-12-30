import { describe, expect, it } from 'vitest';
import { buildSpectralChangeEvidence } from '../src/spectral-change-evidence.js';

const version = '6.14.1';
const inventory = ['openapi.yaml', 'src/other.yaml'];
const changed = [{ path: 'openapi.yaml', lines: [{ start: 1, end: 3 }] }];
const diagnostic = {
  rule: 'operation-tag-defined',
  path: 'openapi.yaml',
  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 8 } },
  severity: 0,
};
const run = (
  docs: unknown = inventory,
  toolVersion: unknown = version,
  findings: unknown = [diagnostic],
  changes: unknown = changed,
) =>
  buildSpectralChangeEvidence(
    docs as never,
    toolVersion as never,
    findings as never,
    changes as never,
  );

describe('Spectral change evidence', () => {
  it('converts zero-based ranges once and matches the shared changed-line index', () => {
    expect(run().diagnostics).toEqual([
      {
        rule: 'operation-tag-defined',
        severity: 0,
        toolVersion: version,
        location: {
          path: 'openapi.yaml',
          start: { line: 1, column: 1 },
          end: { line: 1, column: 9 },
        },
        change: 'changed_line',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('canonicalizes accepted leading ./ paths before inventory and changed-line matching', () => {
    const result = run(
      ['./openapi.yaml'],
      version,
      [{ ...diagnostic, path: './openapi.yaml' }],
      changed,
    );
    expect(result.diagnostics).toEqual([
      {
        rule: 'operation-tag-defined',
        severity: 0,
        toolVersion: version,
        location: {
          path: 'openapi.yaml',
          start: { line: 1, column: 1 },
          end: { line: 1, column: 9 },
        },
        change: 'changed_line',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
    expect(
      run(inventory, version, [{ ...diagnostic, path: './openapi.yaml' }]).diagnostics[0]?.change,
    ).toBe('changed_line');
  });

  it('retains multiline ranges and reports unchanged lines as changed files', () => {
    const result = run(inventory, version, [
      {
        ...diagnostic,
        range: { start: { line: 3, character: 2 }, end: { line: 5, character: 4 } },
      },
      {
        ...diagnostic,
        range: { start: { line: 0, character: 4 }, end: { line: 0, character: 4 } },
      },
    ]);
    expect(
      result.diagnostics.map((d) => [d.location.start.line, d.location.end.line, d.change]),
    ).toEqual([
      [1, 1, 'changed_line'],
      [4, 6, 'changed_file'],
    ]);
  });

  it('drops diagnostics for documents outside the reviewed inventory', () => {
    expect(run(inventory, version, [{ ...diagnostic, path: 'external.yaml' }]).diagnostics).toEqual(
      [],
    );
  });

  it('rejects malformed ranges, missing versions and oversized or sparse inputs', () => {
    for (const range of [
      { start: { line: -1, character: 0 }, end: { line: 0, character: 0 } },
      { start: { line: 1, character: 0 }, end: { line: 0, character: 0 } },
      { start: { line: 0, character: -1 }, end: { line: 0, character: 0 } },
      { start: { line: 0, character: 2 }, end: { line: 0, character: 1 } },
    ])
      expect(() => run(inventory, version, [{ ...diagnostic, range }])).toThrow(
        'invalid normalized input',
      );
    expect(() => run(inventory, null, [])).toThrow('invalid normalized input');
    expect(() => run(inventory, version, Array(1001).fill(diagnostic))).toThrow(
      'invalid normalized input',
    );
    expect(() => run(new Array(1), version, [])).toThrow('invalid normalized input');
  });

  it('is deterministic and does not copy arbitrary messages or excerpts', () => {
    const input = [{ ...diagnostic, message: 'private text', source: 'private excerpt' }];
    const result = run(inventory, version, input);
    expect(JSON.stringify(result)).not.toContain('private');
    expect(run(inventory, version, input)).toEqual(result);
    const reverse = [
      { ...diagnostic, path: 'src/other.yaml', rule: 'z-rule' },
      { ...diagnostic, rule: 'a-rule' },
    ];
    expect(run(inventory, version, reverse).diagnostics.map((item) => item.rule)).toEqual([
      'a-rule',
      'z-rule',
    ]);
  });
});
