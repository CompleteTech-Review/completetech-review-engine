import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  projectPromtoolRuleEvidence,
  type PromtoolRuleDiagnostic,
  type PromtoolRuleEvidenceInput,
} from '../src/promtool-rule-evidence.js';

interface ExpectedFile {
  path: string;
  status: string;
  diagnostics: PromtoolRuleDiagnostic[];
}
interface CorpusCase {
  id: string;
  headSha: string;
  inventory: { complete: boolean; paths: string[] };
  invocation: PromtoolRuleEvidenceInput['invocation'];
  expected: { status: string; files: ExpectedFile[] } | { unavailable: string };
}
interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/promtool-coverage-corpus-v1/', import.meta.url),
);
const requiredCaseIds = [
  'similar-rule-filenames',
  'clean-rerun',
  'missing-file-output',
  'conflicting-file-reports',
  'stale-revision',
  'skipped-execution',
  'failed-empty-invocation',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(
  actual: readonly PromtoolRuleDiagnostic[],
  expected: readonly PromtoolRuleDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort();
  expect(files).toEqual(['corpus.json']);
  const corpus = JSON.parse(readFileSync(`${directory}/corpus.json`, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('SignalWatch promtool rule coverage corpus v1', () => {
  it('matches each independent label and measures diagnostic accuracy and checked-file coverage separately', () => {
    const corpus = loadCorpus();
    const actualDiagnostics: PromtoolRuleDiagnostic[] = [];
    const expectedDiagnostics: PromtoolRuleDiagnostic[] = [];
    let checkedFiles = 0;
    let inventoriedFiles = 0;
    const unavailable: string[] = [];

    for (const item of corpus.cases) {
      inventoriedFiles += item.inventory.paths.length;
      const input = {
        headSha: item.headSha,
        inventory: { ...item.inventory, headSha: item.headSha },
        invocation: item.invocation,
      } as PromtoolRuleEvidenceInput;

      if ('unavailable' in item.expected) {
        unavailable.push(`${item.id}:${item.expected.unavailable}`);
        expect(() => projectPromtoolRuleEvidence(input), item.id).toThrow(
          'invalid normalized input',
        );
        continue;
      }

      const result = projectPromtoolRuleEvidence(input);
      expect(result.status, item.id).toBe(item.expected.status);
      expect(
        result.files.map(({ path, status, diagnostics }) => ({ path, status, diagnostics })),
        item.id,
      ).toEqual(item.expected.files);
      checkedFiles += result.files.filter(({ status }) => status === 'checked').length;
      actualDiagnostics.push(
        ...result.files
          .filter(({ status }) => status === 'checked')
          .flatMap(({ diagnostics }) => diagnostics),
      );
      expectedDiagnostics.push(
        ...item.expected.files
          .filter(({ status }) => status === 'checked')
          .flatMap(({ diagnostics }) => diagnostics),
      );
    }

    const diagnostics = score(actualDiagnostics, expectedDiagnostics);
    const coverage = { checkedFiles, inventoriedFiles, ratio: checkedFiles / inventoriedFiles };
    console.info('diagnostic precision and recall', diagnostics);
    console.info('checked-file coverage', coverage);
    console.info('unavailable cases', unavailable);
    expect(diagnostics).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(coverage).toEqual({ checkedFiles: 6, inventoriedFiles: 13, ratio: 6 / 13 });
    expect(unavailable).toEqual(['stale-revision:stale-revision']);
  });

  it('makes a wrong diagnostic label fail one-to-one matching and keeps failed empty output out of coverage', () => {
    const corpus = loadCorpus();
    const caseWithFinding = corpus.cases.find(({ id }) => id === 'similar-rule-filenames')!;
    const actual = projectPromtoolRuleEvidence({
      headSha: caseWithFinding.headSha,
      inventory: { ...caseWithFinding.inventory, headSha: caseWithFinding.headSha },
      invocation: caseWithFinding.invocation,
    }).files.flatMap(({ diagnostics }) => diagnostics);
    const labels = (caseWithFinding.expected as { files: ExpectedFile[] }).files.flatMap(
      ({ diagnostics }) => diagnostics,
    );
    const moved = labels.map((label) =>
      label.rule === 'BadExpr' ? { ...label, location: { line: 18, column: 4 } } : label,
    );
    expect(score(actual, moved)).toMatchObject({ extras: 1, misses: 1 });

    const failed = corpus.cases.find(({ id }) => id === 'failed-empty-invocation')!;
    const result = projectPromtoolRuleEvidence({
      headSha: failed.headSha,
      inventory: { ...failed.inventory, headSha: failed.headSha },
      invocation: failed.invocation,
    });
    expect(result.files.filter(({ status }) => status === 'checked')).toHaveLength(0);
    expect(result.files.every(({ status }) => status === 'not-run')).toBe(true);
  });
});
