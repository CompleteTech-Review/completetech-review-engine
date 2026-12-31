import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkReleaseEntryPointTargets,
  type EntryPointMissingRecord,
} from '../src/release-entrypoint-targets.js';

interface CorpusCase {
  id: string;
  base: Parameters<typeof checkReleaseEntryPointTargets>[0]['base'];
  head: Parameters<typeof checkReleaseEntryPointTargets>[0]['head'];
  otherPackage?: Parameters<typeof checkReleaseEntryPointTargets>[0]['base'];
  expected: EntryPointMissingRecord[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/release-entry-target-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

function score(
  actual: readonly EntryPointMissingRecord[],
  expected: readonly EntryPointMissingRecord[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const record of actual) {
    const index = remaining.findIndex(
      (label) =>
        JSON.stringify(Object.entries(label).sort()) ===
        JSON.stringify(Object.entries(record).sort()),
    );
    if (index !== -1) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

describe('release entry-point target corpus v1', () => {
  it('scores independently labeled missing targets one to one', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'retained-export-target-absent-from-package',
      'missing-types-with-present-runtime',
      'shared-targets-are-scoped-to-subpath',
      'same-relative-path-in-another-package-is-independent',
      'corrected-package-includes-all-declared-targets',
      'incomplete-inventory-does-not-claim-missing-file',
    ]);

    let actualAll: EntryPointMissingRecord[] = [];
    let expectedAll: EntryPointMissingRecord[] = [];
    for (const item of corpus.cases) {
      const result = checkReleaseEntryPointTargets({ base: item.base, head: item.head });
      const actual = result.diagnostics
        .filter((diagnostic) => diagnostic.code === 'missing-target')
        .map(({ packageName, subpath, condition, targetPath, isDeclaration }) => ({
          packageName,
          subpath,
          condition,
          targetPath,
          isDeclaration,
        }));
      const itemScore = score(actual, item.expected);
      expect(itemScore.falsePositives, item.id).toBe(0);
      expect(itemScore.misses, item.id).toBe(0);
      if (item.id === 'incomplete-inventory-does-not-claim-missing-file') {
        expect(result.status).toBe('inconclusive');
        expect(result.diagnostics.map(({ code }) => code)).toEqual(['incomplete-inventory']);
      } else {
        expect(result.status).toBe('complete');
      }
      if (item.otherPackage) {
        const independent = checkReleaseEntryPointTargets({
          base: item.otherPackage,
          head: item.otherPackage,
        });
        expect(independent.diagnostics).toEqual([]);
      }
      actualAll = [...actualAll, ...actual];
      expectedAll = [...expectedAll, ...item.expected];
    }

    const totals = score(actualAll, expectedAll);
    console.info(`fixture missing-target labels: ${JSON.stringify(totals)}`);
    expect(totals).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('is independent of target and packed-file ordering', () => {
    for (const item of corpus.cases) {
      const normal = checkReleaseEntryPointTargets({ base: item.base, head: item.head });
      const reversed = checkReleaseEntryPointTargets({
        base: {
          ...item.base,
          targets: [...item.base.targets].reverse(),
          packedFiles: [...item.base.packedFiles].reverse(),
        },
        head: {
          ...item.head,
          targets: [...item.head.targets].reverse(),
          packedFiles: [...item.head.packedFiles].reverse(),
        },
      });
      expect(reversed).toEqual(normal);
    }
  });

  it('rejects a deliberately wrong label and does not reuse labels', () => {
    const item = corpus.cases.find(({ id }) => id === 'retained-export-target-absent-from-package');
    expect(item).toBeDefined();
    const actual = checkReleaseEntryPointTargets({ base: item!.base, head: item!.head })
      .diagnostics.filter((diagnostic) => diagnostic.code === 'missing-target')
      .map(({ packageName, subpath, condition, targetPath, isDeclaration }) => ({
        packageName,
        subpath,
        condition,
        targetPath,
        isDeclaration,
      }));
    expect(score(actual, [{ ...item!.expected[0]!, condition: 'require' }])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([...actual, ...actual], item!.expected)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
    });
  });
});
