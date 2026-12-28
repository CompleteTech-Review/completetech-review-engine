import { describe, expect, it } from 'vitest';
import { mapAriaRuleEvidence } from '../src/aria-rule-evidence.js';

const provenance = { status: 'executed' as const, tool: 'lint', toolVersion: '1.2.3' };
const mappings = {
  version: '2026.1',
  rules: [
    {
      tool: 'lint',
      toolVersion: '1.2.3',
      rule: 'aria/name',
      findingType: 'aria' as const,
      wcag: ['1.3.1', '4.1.2'],
    },
    {
      tool: 'lint',
      toolVersion: '1.2.3',
      rule: 'semantic/heading',
      findingType: 'semantics' as const,
      wcag: ['1.3.1'],
    },
  ],
};
const observation = {
  rule: 'aria/name',
  location: { path: 'src/a.tsx', line: 4, column: 7, endLine: 4, endColumn: 12 },
};
const run = (p: unknown, m: unknown, o: unknown) =>
  mapAriaRuleEvidence(p as never, m as never, o as never);

describe('offline ARIA rule evidence', () => {
  it('preserves valid repository paths in a mixed batch', () => {
    const paths = [
      'apps/web/app/dashboard/[tenantId]/page.tsx',
      './src/a file.tsx',
      'src/ordinary.tsx',
      'a'.repeat(512),
    ];
    const result = mapAriaRuleEvidence(
      provenance,
      mappings,
      paths.map((path) => ({ rule: 'aria/name', location: { path, line: 1 } })),
    );
    expect(result.diagnostics.map((diagnostic) => diagnostic.location.path)).toEqual(paths);
  });
  it('maps several criteria and preserves rule, exact locations and duplicate observations', () => {
    const input = [
      observation,
      observation,
      { rule: 'semantic/heading', location: { path: 'src/b.tsx', line: 9 } },
      { rule: 'unknown/rule', location: { path: 'src/c.tsx', line: 1 } },
    ];
    const before = structuredClone(input);
    const result = mapAriaRuleEvidence(provenance, mappings, input);
    expect(result.diagnostics).toHaveLength(4);
    expect(result.diagnostics[0]).toEqual({
      rule: 'aria/name',
      location: observation.location,
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['1.3.1', '4.1.2'],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
    expect(result.diagnostics[1]).toEqual(result.diagnostics[0]);
    expect(result.diagnostics[2]).toMatchObject({
      rule: 'semantic/heading',
      findingType: 'semantics',
      wcag: ['1.3.1'],
    });
    expect(result.diagnostics[3]).toEqual({
      rule: 'unknown/rule',
      location: { path: 'src/c.tsx', line: 1 },
      mapping: 'unmapped',
      wcag: [],
      evidenceLevel: 'static_tool',
      evidence: { source: 'static_tool', tier: 0 },
    });
    expect(result.mappingVersion).toBe('2026.1');
    expect(input).toEqual(before);
    expect(mapAriaRuleEvidence(provenance, mappings, input)).toEqual(result);
  });
  it('requires separate executed provenance and uses exact tool versions', () => {
    expect(() => run({ ...provenance, status: 'not-run' }, mappings, [observation])).toThrow(
      'invalid normalized input',
    );
    expect(() => run(undefined, mappings, [observation])).toThrow('invalid normalized input');
    expect(
      run({ ...provenance, toolVersion: '2.0' }, mappings, [observation]).diagnostics[0],
    ).toMatchObject({ mapping: 'unmapped' });
  });
  it('preserves mapping build metadata and matches only the exact tool build', () => {
    const toolVersion = '1.2.3+build.4';
    const reviewed = {
      version: '2.0.0+review.7',
      rules: mappings.rules.map((rule) => ({ ...rule, toolVersion })),
    };
    const result = mapAriaRuleEvidence({ ...provenance, toolVersion }, reviewed, [observation]);
    expect(result.mappingVersion).toBe(reviewed.version);
    expect(result.diagnostics[0]?.mapping).toBe('mapped');
    const other = { ...provenance, toolVersion: '1.2.3+build.5' };
    expect(mapAriaRuleEvidence(other, reviewed, [observation]).diagnostics[0]?.mapping).toBe(
      'unmapped',
    );
  });
  it('limits versions to 128 characters and reserves plus signs for versions', () => {
    const version = '1.2.3+'.padEnd(128, 'a');
    expect(run(provenance, { ...mappings, version }, []).mappingVersion).toBe(version);
    expect(() => run(provenance, { ...mappings, version: version + 'a' }, [])).toThrow(
      'invalid normalized input',
    );
    expect(() => run({ ...provenance, tool: 'lint+extra' }, mappings, [])).toThrow(
      'invalid normalized input',
    );
    expect(() => run(provenance, mappings, [{ ...observation, rule: 'aria+name' }])).toThrow(
      'invalid normalized input',
    );
  });
  it('rejects behavioral classifications and ambiguous or invalid mappings', () => {
    for (const findingType of ['keyboard', 'focus', 'contrast', 'runtime'])
      expect(() =>
        run(provenance, { ...mappings, rules: [{ ...mappings.rules[0], findingType }] }, [
          observation,
        ]),
      ).toThrow('invalid normalized input');
    expect(() =>
      run(provenance, { ...mappings, rules: [mappings.rules[0], mappings.rules[0]] }, [
        observation,
      ]),
    ).toThrow('invalid normalized input');
    for (const wcag of [[], ['bad'], ['1.3.1', '1.3.1'], Array(11).fill('1.3.1')])
      expect(() =>
        run(provenance, { ...mappings, rules: [{ ...mappings.rules[0], wcag }] }, [observation]),
      ).toThrow('invalid normalized input');
  });
  it('rejects malformed, unsafe, sparse and oversized inputs without echoing them', () => {
    for (const location of [
      { path: '../secret', line: 1 },
      { path: '/root/file', line: 1 },
      { path: '', line: 1 },
      { path: 'a//b', line: 1 },
      { path: 'a/./b', line: 1 },
      { path: 'a/../b', line: 1 },
      { path: 'a\\b', line: 1 },
      { path: 'a:b', line: 1 },
      { path: 'a\nfile', line: 1 },
      { path: 'a'.repeat(513), line: 1 },
      { path: 'a', line: 0 },
      { path: 'a', line: 2, endLine: 1 },
      { path: 'a', line: 2, column: 3, endLine: 2, endColumn: 2 },
      { path: 'a', line: 1, endColumn: 2 },
    ])
      expect(() => run(provenance, mappings, [{ ...observation, location }])).toThrow(
        'invalid normalized input',
      );
    expect(() => run(provenance, mappings, new Array(1))).toThrow('invalid normalized input');
    expect(() => run(provenance, mappings, Array(1001).fill(observation))).toThrow(
      'invalid normalized input',
    );
    expect(() =>
      run(provenance, { ...mappings, rules: Array(1001).fill(mappings.rules[0]) }, []),
    ).toThrow('invalid normalized input');
    expect(() => run(provenance, mappings, [{ ...observation, rule: 'private message' }])).toThrow(
      'invalid normalized input',
    );
  });
  it('ignores untrusted extra report metadata and does not copy raw messages', () => {
    const result = run(provenance, mappings, [
      {
        ...observation,
        message: 'secret text',
        evidenceLevel: 'runtime_verified',
        location: { ...observation.location, extra: 'secret text' },
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('secret text');
    expect(result.diagnostics[0]?.evidenceLevel).toBe('static_tool');
  });
});
