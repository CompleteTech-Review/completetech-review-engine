import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkChangesetReleaseLevels,
  type ChangesetReleaseLevelDiagnostic,
} from '../src/changeset-release-level.js';

type Case = {
  id: string;
  input: Parameters<typeof checkChangesetReleaseLevels>[0];
  expected: ChangesetReleaseLevelDiagnostic[];
};
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/release-bump-sufficiency-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const expectedIds = [
  'partial-and-competing-declarations',
  'independent-mappings-and-visible-ambiguity',
];
const key = (item: ChangesetReleaseLevelDiagnostic) => JSON.stringify(item);

function score(
  expected: readonly ChangesetReleaseLevelDiagnostic[],
  actual: readonly ChangesetReleaseLevelDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => key(label) === key(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('release bump sufficiency corpus v1', () => {
  it('replays independently labeled missing, insufficient and ambiguous results one to one', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);

    const expected: ChangesetReleaseLevelDiagnostic[] = [];
    const actual: ChangesetReleaseLevelDiagnostic[] = [];
    for (const item of corpus.cases) {
      const findings = checkChangesetReleaseLevels(item.input).diagnostics;
      expect(score(item.expected, findings).extras, `${item.id}: spurious diagnostics`).toBe(0);
      expect(score(item.expected, findings).misses, `${item.id}: missed diagnostics`).toBe(0);
      expected.push(...item.expected);
      actual.push(...findings);
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const changedLabel = [
      {
        ...expected[0]!,
        packageName: '@fictional/wrong-package',
      } as ChangesetReleaseLevelDiagnostic,
    ];
    expect(score(changedLabel, [expected[0]!])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('raising one declaration clears only that package and keeps ambiguous mappings visible', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { cases: Case[] };
    const item = corpus.cases.find((candidate) => candidate.id === expectedIds[0])!;
    const raised = checkChangesetReleaseLevels({
      ...item.input,
      declarations: [
        ...item.input.declarations,
        { packageName: '@fictional/widget', bump: 'major' },
      ],
    });
    expect(raised.diagnostics).toEqual(
      item.expected.filter((finding) => finding.packageName !== '@fictional/widget'),
    );

    const ambiguous = corpus.cases.find((candidate) => candidate.id === expectedIds[1])!;
    expect(checkChangesetReleaseLevels(ambiguous.input).diagnostics).toContainEqual(
      ambiguous.expected.find((finding) => finding.code === 'ambiguous-package-mapping'),
    );
  });
});
