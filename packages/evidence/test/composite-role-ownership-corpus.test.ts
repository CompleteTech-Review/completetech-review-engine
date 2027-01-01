import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  evaluateAriaRequiredOwnedRoles,
  type AriaRequiredOwnedRolesInput,
  type AriaRequiredOwnedRolesResult,
} from '../src/aria-required-owned-roles.js';

type Diagnostic = AriaRequiredOwnedRolesResult['diagnostics'][number];
type Observation = Diagnostic & { caseId: string; mappingVersion: string };
interface CorpusCase {
  id: string;
  tree: AriaRequiredOwnedRolesInput['tree'];
  expected: Pick<Diagnostic, 'ownerId' | 'role' | 'alternative' | 'wcag'>[];
}

const path = new URL(
  '../../../fixtures/evaluation/composite-role-ownership-corpus-v1/corpus.json',
  import.meta.url,
);
const { version, mapping, cases } = JSON.parse(readFileSync(path, 'utf8')) as {
  version: number;
  mapping: AriaRequiredOwnedRolesInput['mapping'];
  cases: CorpusCase[];
};
const mappingVersion = 'synthetic-ownership-v1';

function fixture(id: string) {
  return cases.find((item) => item.id === id)!;
}

const labels = cases.flatMap(({ id, expected }) =>
  expected.map((label): Observation => ({
    caseId: id,
    mappingVersion,
    ...label,
    evidenceLevel: 'static_tool',
    evidence: { source: 'static_tool', tier: 0 },
  })),
);

function replay({ id, tree }: CorpusCase): Observation[] {
  const result = evaluateAriaRequiredOwnedRoles({ mapping, tree });
  expect(result, id).toMatchObject({
    validatorVersion: '1.0.0',
    mappingVersion,
    status: 'complete',
    evidenceCeiling: 'static_tool',
  });
  return result.diagnostics.map((diagnostic) => ({
    caseId: id,
    mappingVersion: result.mappingVersion,
    ...diagnostic,
  }));
}

function score(observations: Observation[]) {
  const remaining = [...labels];
  for (const observation of observations) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = labels.length - remaining.length;
  return {
    truePositives,
    extras: observations.length - truePositives,
    misses: remaining.length,
    precision: observations.length ? truePositives / observations.length : null,
    recall: truePositives / labels.length,
  };
}

describe('AccessFirst composite role ownership corpus v1', () => {
  it('pins the seeded and clean cases', () => {
    expect(version).toBe(1);
    expect(cases.filter(({ expected }) => expected.length).map(({ id }) => id)).toEqual([
      'direct-left',
      'direct-right',
      'nested-left',
      'nested-right',
      'unrelated-additions',
      'other-composite',
      'wrong-wrapper',
    ]);
    expect(cases.filter(({ expected }) => !expected.length).map(({ id }) => id)).toEqual([
      'both-satisfied',
      'alternative-role',
    ]);
  });

  it.each([
    ['direct', 'left', 'right'],
    ['nested', 'left-group', 'right-group'],
  ])('moves only the option edge in the %s pair', (kind, from, to) => {
    const before = fixture(`${kind}-left`).tree;
    const after = fixture(`${kind}-right`).tree;
    expect(before.nodes.filter(({ role }) => role === 'option').map(({ id }) => id)).toEqual([
      'choice',
    ]);
    expect(before.nodes.find(({ id }) => id === from)?.ownedChildren).toEqual(['choice']);
    expect(before.nodes.find(({ id }) => id === to)?.ownedChildren).toEqual([]);
    expect(after).toEqual({
      ...before,
      nodes: before.nodes.map((node) => {
        if (node.id === from) return { ...node, ownedChildren: [] };
        if (node.id === to) return { ...node, ownedChildren: ['choice'] };
        return node;
      }),
    });
  });

  it('keeps the same omissions after adding a button and a stray option', () => {
    const baseline = fixture('direct-right');
    const additions = fixture('unrelated-additions');
    expect(additions.tree.nodes).toEqual([
      ...baseline.tree.nodes.map((node) => {
        if (node.id === 'root') return { ...node, ownedChildren: [...node.ownedChildren, 'stray'] };
        if (node.id === 'left') return { ...node, ownedChildren: ['action'] };
        return node;
      }),
      { id: 'action', role: 'button', ownedChildren: [], childrenComplete: true },
      { id: 'stray', role: 'option', ownedChildren: [], childrenComplete: true },
    ]);
    expect(replay(additions)).toEqual(
      replay(baseline).map((item) => ({ ...item, caseId: additions.id })),
    );
  });

  it('matches each unmet alternative once within its case, owner and mapping', () => {
    const observations = cases.flatMap(replay);
    const measured = score(observations);
    console.info('Composite role ownership corpus v1', measured);
    for (const { id } of cases) {
      expect(
        observations.filter((item) => item.caseId === id),
        id,
      ).toEqual(labels.filter((label) => label.caseId === id));
    }
    expect(measured).toEqual({ truePositives: 13, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it('penalizes swapping owners even with unchanged case and owner totals', () => {
    const swapped = cases.flatMap(replay).map((item) => {
      if (item.caseId === 'direct-left') return { ...item, ownerId: 'left' };
      if (item.caseId === 'direct-right') return { ...item, ownerId: 'right' };
      return item;
    });
    expect(score(swapped)).toEqual({
      truePositives: 9,
      extras: 4,
      misses: 4,
      precision: 9 / 13,
      recall: 9 / 13,
    });
  });

  it.each([
    { role: 'grid' },
    { alternative: ['option', 'group'] },
    { mappingVersion: 'synthetic-ownership-v2' },
  ])('counts a misattributed observation as both extra and missing %o', (change) => {
    const [first, ...rest] = cases.flatMap(replay);
    expect(score([{ ...first!, ...change }, ...rest])).toEqual({
      truePositives: 12,
      extras: 1,
      misses: 1,
      precision: 12 / 13,
      recall: 12 / 13,
    });
  });

  it('cannot reuse a matched label for a duplicate observation', () => {
    const [, direct, ...rest] = cases.flatMap(replay);
    expect(score([direct!, direct!, ...rest])).toEqual({
      truePositives: 12,
      extras: 1,
      misses: 1,
      precision: 12 / 13,
      recall: 12 / 13,
    });
  });

  it('penalizes exchanging the WCAG references between paths', () => {
    const [grouped, direct, ...rest] = cases.flatMap(replay);
    expect(
      score([{ ...grouped!, wcag: direct!.wcag }, { ...direct!, wcag: grouped!.wcag }, ...rest]),
    ).toEqual({
      truePositives: 11,
      extras: 2,
      misses: 2,
      precision: 11 / 13,
      recall: 11 / 13,
    });
  });
});
