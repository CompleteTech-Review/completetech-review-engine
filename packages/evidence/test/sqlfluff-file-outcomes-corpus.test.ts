import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { indexChangedLines } from '../src/changed-lines.js';
import {
  mapSqlfluffJsonAdmission,
  type SqlfluffJsonAdmissionInput,
} from '../src/sqlfluff-json-admission.js';
import { SQLFLUFF_PINNED_VERSION } from '../src/sqlfluff-change-evidence.js';

interface FileLabel {
  path: string;
  status: 'succeeded' | 'failed';
  failure?: 'parsing' | 'templating';
}

interface DiagnosticLabel {
  path: string;
  line: number;
  position: number;
  code: string;
  changeMatch: string;
  evidenceLevel: 'static_tool';
}

interface CorpusCase {
  id: string;
  reviewedFiles: string[];
  changedLines: Parameters<typeof indexChangedLines>[0];
  lintFiles: SqlfluffJsonAdmissionInput['lintFiles'];
  availability?: 'available' | 'unavailable';
  expectedFiles: FileLabel[];
  expectedDiagnostics: DiagnosticLabel[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/sqlfluff-file-outcomes-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  toolVersion: string;
  cases: CorpusCase[];
};

function score(actual: readonly DiagnosticLabel[], expected: readonly DiagnosticLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const occurrence of actual) {
    const index = remaining.findIndex(
      (label) =>
        JSON.stringify(Object.entries(label).sort()) ===
        JSON.stringify(Object.entries(occurrence).sort()),
    );
    if (index >= 0) {
      truePositives++;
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

describe('SQLFluff file outcomes corpus v1', () => {
  it('pins the version and labels file availability independently from diagnostics', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.toolVersion).toBe(SQLFLUFF_PINNED_VERSION);
    expect(corpus.toolVersion).toBe('3.4.2');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'mixed-migration',
      'corrected-revision',
      'missing-file-output',
      'conflicting-file-failures',
    ]);

    const availableActual: DiagnosticLabel[] = [];
    const availableExpected: DiagnosticLabel[] = [];
    let unavailable = 0;
    for (const item of corpus.cases) {
      const input: SqlfluffJsonAdmissionInput = {
        toolVersion: corpus.toolVersion,
        reviewedFiles: item.reviewedFiles,
        lintFiles: item.lintFiles,
        changedLines: indexChangedLines(item.changedLines),
      };
      if (item.availability === 'unavailable') {
        unavailable++;
        expect(() => mapSqlfluffJsonAdmission(input), item.id).toThrow();
        continue;
      }

      const result = mapSqlfluffJsonAdmission(input);
      expect(
        result.files.map(({ path, status, failure }) => ({
          path,
          status,
          ...(failure ? { failure } : {}),
        })),
        `${item.id}: file outcomes`,
      ).toEqual(item.expectedFiles);
      const diagnostics = result.files.flatMap((file) => file.diagnostics);
      expect(
        diagnostics.some(
          (diagnostic) =>
            result.files.find(({ path }) => path === diagnostic.path)?.status === 'failed',
        ),
      ).toBe(false);
      expect(score(diagnostics, item.expectedDiagnostics), `${item.id}: diagnostic labels`).toEqual(
        {
          truePositives: item.expectedDiagnostics.length,
          falsePositives: 0,
          misses: 0,
          precision: item.expectedDiagnostics.length ? 1 : null,
          recall: item.expectedDiagnostics.length ? 1 : null,
        },
      );
      availableActual.push(...diagnostics);
      availableExpected.push(...item.expectedDiagnostics);
    }

    const local = score(availableActual, availableExpected);
    console.info(
      `local diagnostic precision/recall: ${JSON.stringify({ precision: local.precision, recall: local.recall })}`,
    );
    console.info(`unavailable cases: ${unavailable}`);
    expect(local).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toBe(2);
  });

  it('consumes diagnostic occurrences one to one and exposes a wrong label as a miss and extra', () => {
    const item = corpus.cases.find(({ id }) => id === 'mixed-migration');
    expect(item).toBeDefined();
    const result = mapSqlfluffJsonAdmission({
      toolVersion: corpus.toolVersion,
      reviewedFiles: item!.reviewedFiles,
      lintFiles: item!.lintFiles,
      changedLines: indexChangedLines(item!.changedLines),
    });
    const actual = result.files.flatMap((file) => file.diagnostics);
    const wrong = item!.expectedDiagnostics.map((label, index) =>
      index === 0 ? { ...label, position: label.position + 1 } : label,
    );
    expect(score(actual, wrong)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
    expect(score([...actual, ...actual], item!.expectedDiagnostics)).toMatchObject({
      truePositives: 2,
      falsePositives: 2,
      misses: 0,
    });
  });
});
