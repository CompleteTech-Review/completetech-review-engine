import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { loadEvaluationCorpus } from '../src/corpus.js';
import { trimIndent as base } from '../../../fixtures/evaluation/markdown-v1/base.js';
import { trimIndent as head } from '../../../fixtures/evaluation/markdown-v1/head.js';

it('admits the labeled case and demonstrates the word-spacing regression', async () => {
  const root = resolve(import.meta.dirname, '../../../fixtures/evaluation/markdown-v1');
  const corpus = await loadEvaluationCorpus(root, 'manifest.json');
  expect(corpus.cases[0]!.expected).toEqual([
    { file: 'src/indent.ts', severity: 'high', title: 'Preserve spaces within list text', line: 1 },
  ]);
  expect(base('  blue sky')).toBe('blue sky');
  expect(head('  blue sky')).toBe('bluesky');
});
