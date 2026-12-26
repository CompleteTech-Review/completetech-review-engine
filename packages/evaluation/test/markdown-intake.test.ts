import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { loadEvaluationCorpus } from '../src/corpus.js';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

it('admits the labeled case and demonstrates the word-spacing regression', async () => {
  const root = resolve(import.meta.dirname, '../../../fixtures/evaluation/markdown-v1');
  const corpus = await loadEvaluationCorpus(root, 'manifest.json');
  expect(corpus.cases[0]!.expected).toEqual([
    { file: 'src/indent.ts', severity: 'high', title: 'Preserve spaces within list text', line: 1 },
  ]);
  const execute = async (file: string): Promise<string> => {
    const source = await readFile(resolve(root, file), 'utf8');
    const compiled = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS },
    });
    const exports: { trimIndent?: (line: string) => string } = {};
    runInNewContext(compiled.outputText, { exports });
    return exports.trimIndent!('  blue sky');
  };
  expect(await execute('base.ts')).toBe('blue sky');
  expect(await execute('head.ts')).toBe('bluesky');
});
