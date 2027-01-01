import { describe, expect, it } from 'vitest';
import { evaluateAriaRadiogroupNameLoss } from '../src/aria-radiogroup-name-loss.js';

const provenance = { status: 'executed' as const, tool: 'accessfirst', toolVersion: '1.0.0' };
const mappings = {
  version: '2027.1',
  rules: [
    {
      tool: 'accessfirst',
      toolVersion: '1.0.0',
      rule: 'accessfirst/radiogroup-name-loss',
      findingType: 'aria' as const,
      wcag: ['4.1.2'],
    },
  ],
};
const group = {
  documentId: 'doc',
  treeScopeId: 'root',
  stableId: 'choices',
  role: 'radiogroup',
  nameStatus: 'resolved' as const,
  location: { path: 'src/form.tsx', line: 10, column: 2 },
};
const radio = (id: string, label: string) => ({
  documentId: 'doc',
  treeScopeId: 'root',
  stableId: id,
  role: 'radio',
  nameStatus: 'resolved' as const,
  location: { path: 'src/form.tsx', line: id === 'a' ? 11 : 12 },
  groupStableId: 'choices',
  optionLabel: label,
});
const snapshot = (id: string, elements: readonly unknown[], complete = true) => ({
  snapshotId: id,
  complete,
  elements,
});
const changed = [{ path: 'src/form.tsx', lines: [{ start: 1, end: 30 }] }];
const run = (before: unknown, after: unknown, mapping = mappings) =>
  evaluateAriaRadiogroupNameLoss(
    provenance,
    mapping as never,
    before as never,
    after as never,
    changed,
  );

describe('static radiogroup accessible name loss', () => {
  it('reports a removed group label while keeping every option name separate', () => {
    const result = run(
      snapshot('before', [group, radio('a', 'Email'), radio('b', 'Phone')]),
      snapshot('after', [
        { ...group, nameStatus: 'missing', location: { path: 'src/form.tsx', line: 15 } },
        radio('a', 'Email'),
        radio('b', 'Phone'),
      ]),
    );
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      documentId: 'doc',
      treeScopeId: 'root',
      stableId: 'choices',
      baselineLocation: group.location,
      currentLocation: { path: 'src/form.tsx', line: 15 },
      optionNames: ['Email', 'Phone'],
    });
    expect(result.diagnostics[0]).toMatchObject({
      mapping: 'mapped',
      wcag: ['4.1.2'],
      evidenceLevel: 'static_tool',
    });
  });

  it('accepts a replacement naming mechanism and does not confuse option names with group name', () => {
    const before = snapshot('before', [group, radio('a', 'Email')]);
    const after = snapshot('after', [
      { ...group, nameStatus: 'resolved', nameSource: 'aria-label' },
      radio('a', 'Email'),
    ]);
    expect(run(before, after).findings).toEqual([]);
  });

  it('keeps same IDs in separate tree scopes distinct', () => {
    const second = { ...group, treeScopeId: 'shadow' };
    const result = run(
      snapshot('before', [group, second]),
      snapshot('after', [
        { ...group, nameStatus: 'missing' },
        { ...second, nameStatus: 'resolved' },
      ]),
    );
    expect(result.findings.map((finding) => finding.treeScopeId)).toEqual(['root']);
  });

  it('is stable when complete tree observations and options are reordered', () => {
    const before = snapshot('before', [group, radio('a', 'Email'), radio('b', 'Phone')]);
    const after = snapshot('after', [
      { ...group, nameStatus: 'missing' },
      radio('b', 'Phone'),
      radio('a', 'Email'),
    ]);
    expect(run(before, after)).toEqual(
      run(
        snapshot('before', [...before.elements].reverse()),
        snapshot('after', [...after.elements].reverse()),
      ),
    );
  });

  it('does not report a previously unnamed group and leaves unresolved sources unknown', () => {
    const unnamed = { ...group, nameStatus: 'missing' as const };
    const result = run(
      snapshot('before', [unnamed, { ...group, stableId: 'dynamic' }]),
      snapshot('after', [
        { ...unnamed, nameStatus: 'missing' },
        { ...group, stableId: 'dynamic', nameStatus: 'indeterminate' },
      ]),
    );
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toBe(1);
  });

  it('keeps explicitly dynamic name sources unknown', () => {
    const result = run(
      snapshot('before', [{ ...group, nameSource: 'dynamic' }]),
      snapshot('after', [{ ...group, nameStatus: 'missing', nameSource: 'dynamic' }]),
    );
    expect(result.findings).toEqual([]);
    expect(result.inconclusive).toBe(1);
  });

  it('reports missing mapping coverage as unmapped and rejects incomplete trees', () => {
    const result = run(
      snapshot('before', [group]),
      snapshot('after', [{ ...group, nameStatus: 'missing' }]),
      { version: '2027.1', rules: [] },
    );
    expect(result.diagnostics[0]).toMatchObject({ mapping: 'unmapped', wcag: [] });
    expect(() => run(snapshot('before', [group], false), snapshot('after', [group]))).toThrow(
      'invalid normalized input',
    );
  });
});
