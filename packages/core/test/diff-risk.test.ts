import { describe, expect, it } from 'vitest';
import { scoreDiffRisk, type DiffRiskInput, type DiffRiskRubric } from '../src/diff-risk.js';
import {
  CHANGED_AREAS,
  CHANGED_AREA_TAXONOMY_VERSION,
  type ChangedArea,
} from '../src/routing-areas.js';

function fixtureRubric(): DiffRiskRubric {
  const weights: Partial<Record<ChangedArea, number>> = { documentation: 3, frontend: 7 };
  return {
    method: 'weighted-sum-v1',
    version: 'example-1',
    areaWeights: CHANGED_AREAS.map((area) => ({
      area,
      weight: weights[area] ?? 0,
    })),
    perChangedLine: 2,
    sensitivityWeights: [
      { key: 'ordinary', weight: 1 },
      { key: 'shared', weight: 5 },
    ],
  };
}

const input: DiffRiskInput = {
  paths: ['notes/overview.md', 'components/palette.css', 'notes/guide.md'],
  changedLines: 4,
  sensitivity: 'shared',
};

describe('scoreDiffRisk', () => {
  it('records the exact inputs and versioned rubric with a replayable score', () => {
    const rubric = fixtureRubric();
    const record = scoreDiffRisk(input, rubric);
    expect(record).toStrictEqual({
      score: 23,
      inputs: {
        paths: ['components/palette.css', 'notes/guide.md', 'notes/overview.md'],
        changedLines: 4,
        sensitivity: 'shared',
      },
      taxonomyVersion: CHANGED_AREA_TAXONOMY_VERSION,
      areas: ['documentation', 'frontend'],
      rubric,
    });
    expect(scoreDiffRisk(record.inputs, record.rubric)).toStrictEqual(record);
  });

  it('is stable across path aliases, duplicates, input order and rubric order', () => {
    const rubric = fixtureRubric();
    const expected = scoreDiffRisk(input, rubric);
    const reordered = scoreDiffRisk(
      { ...input, paths: ['./notes/guide.md', 'notes\\overview.md', ...input.paths] },
      {
        ...rubric,
        areaWeights: [...rubric.areaWeights].reverse(),
        sensitivityWeights: [...rubric.sensitivityWeights].reverse(),
      },
    );
    expect(JSON.stringify(reordered)).toBe(JSON.stringify(expected));
  });

  it('preserves literal colons in canonical Git paths', () => {
    const paths = ['a:notes.md', 'b:/notes/guide.md'];
    const record = scoreDiffRisk({ ...input, paths }, fixtureRubric());
    expect(record.inputs.paths).toEqual(paths);
    expect(record.areas).toEqual(['documentation']);
  });

  it('uses the explicit path, size and sensitivity weights independently', () => {
    const rubric = fixtureRubric();
    expect(scoreDiffRisk({ ...input, paths: ['notes/guide.md'] }, rubric).score).toBe(16);
    expect(scoreDiffRisk({ ...input, changedLines: 5 }, rubric).score).toBe(25);
    expect(scoreDiffRisk({ ...input, sensitivity: 'ordinary' }, rubric).score).toBe(19);
  });

  it('retains input and rubric values independently of caller mutation', () => {
    const changed = { ...input, paths: [...input.paths] };
    const rubric = fixtureRubric();
    const record = scoreDiffRisk(changed, rubric);
    changed.paths.length = 0;
    rubric.areaWeights.length = 0;
    rubric.sensitivityWeights[1]!.weight = 6;
    expect(scoreDiffRisk(record.inputs, record.rubric)).toStrictEqual(record);
    expect(record.score).toBe(23);
  });

  it('accepts zero changed lines and applies the specified sensitivity weight', () => {
    const rubric = fixtureRubric();
    const empty = scoreDiffRisk({ paths: [], changedLines: -0, sensitivity: 'shared' }, rubric);
    expect(empty.inputs.changedLines).toBe(0);
    expect(empty.score).toBe(5);
    expect(scoreDiffRisk({ ...input, changedLines: 0 }, rubric).score).toBe(15);
  });

  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid counts and weights (%s)',
    (value) => {
      const rubric = fixtureRubric();
      expect(() => scoreDiffRisk({ ...input, changedLines: value }, rubric)).toThrow();
      expect(() => scoreDiffRisk(input, { ...rubric, perChangedLine: value })).toThrow();
    },
  );

  it.each([
    '',
    '.',
    '/notes/guide.md',
    'C:\\notes\\guide.md',
    './C:/notes\\guide.md',
    'notes/../guide.md',
    'notes/./guide.md',
    'notes//guide.md',
    'notes/guide.md/',
    'notes/guide\u0000.md',
  ])('rejects invalid paths (%s)', (path) => {
    expect(() => scoreDiffRisk({ ...input, paths: [path] }, fixtureRubric())).toThrow(
      'Expected a bounded repository-relative file path',
    );
  });

  it('bounds the UTF-8 path size and the path count', () => {
    const rubric = fixtureRubric();
    const paths = Array.from({ length: 600 }, (_, index) => `notes/guide-${index}.md`);
    expect(scoreDiffRisk({ ...input, paths }, rubric).inputs.paths).toHaveLength(600);
    expect(() =>
      scoreDiffRisk({ ...input, paths: [...paths, 'notes/extra.md'] }, rubric),
    ).toThrow();
    expect(() =>
      scoreDiffRisk({ ...input, paths: [`notes/${'é'.repeat(2048)}.md`] }, rubric),
    ).toThrow('Expected a bounded repository-relative file path');
  });

  it('rejects a positive changed-line count without paths', () => {
    expect(() => scoreDiffRisk({ ...input, paths: [] }, fixtureRubric())).toThrow(
      'requires at least one changed path',
    );
  });

  it('requires a rubric with one weight per area and unique sensitivity keys', () => {
    const rubric = fixtureRubric();
    const [first, ...rest] = rubric.areaWeights;
    expect(() => scoreDiffRisk(input, { ...rubric, areaWeights: rest })).toThrow();
    expect(() => scoreDiffRisk(input, { ...rubric, areaWeights: [...rest, rest[0]!] })).toThrow(
      'Specify one weight for each changed area',
    );
    expect(() =>
      scoreDiffRisk(input, {
        ...rubric,
        areaWeights: [{ ...first!, weight: -1 }, ...rest],
      }),
    ).toThrow();
    expect(() =>
      scoreDiffRisk(input, {
        ...rubric,
        sensitivityWeights: [...rubric.sensitivityWeights, { key: 'shared', weight: 6 }],
      }),
    ).toThrow('Sensitivity keys must be unique');
  });

  it('requires a version, scoring method and explicit matching sensitivity weight', () => {
    const rubric = fixtureRubric();
    expect(() => scoreDiffRisk(input, { ...rubric, version: '' })).toThrow();
    expect(() => scoreDiffRisk(input, { ...rubric, method: undefined as never })).toThrow();
    expect(() => scoreDiffRisk({ ...input, sensitivity: 'unknown' }, rubric)).toThrow(
      'Sensitivity key is missing from the rubric',
    );
  });

  it('bounds the sensitivity table', () => {
    const rubric = fixtureRubric();
    const extra = Array.from({ length: 99 }, (_, index) => ({ key: `label-${index}`, weight: 1 }));
    expect(() =>
      scoreDiffRisk(input, {
        ...rubric,
        sensitivityWeights: [...rubric.sensitivityWeights, ...extra],
      }),
    ).toThrow();
  });

  it('rejects score overflow without rejecting the largest safe score', () => {
    const rubric = fixtureRubric();
    const max = Number.MAX_SAFE_INTEGER;
    const changed = { paths: ['notes/guide.md'], changedLines: max - 4, sensitivity: 'ordinary' };
    expect(scoreDiffRisk(changed, { ...rubric, perChangedLine: 1 }).score).toBe(max);
    expect(() =>
      scoreDiffRisk(
        { ...changed, changedLines: max - 3 },
        {
          ...rubric,
          perChangedLine: 1,
        },
      ),
    ).toThrow('Diff risk score exceeds the safe integer range');
    expect(() => scoreDiffRisk(changed, rubric)).toThrow(
      'Diff risk score exceeds the safe integer range',
    );
  });
});
