import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { URL } from 'node:url';

const doc = (
  await readFile(
    new URL('../docs/architecture/locale-catalog-id-reuse.md', import.meta.url),
    'utf8',
  )
).replace(/\s+/g, ' ');

test('catalog ID reuse note points to the checks the drift helper performs', () => {
  assert.match(doc, /Missing or incomplete source digests and duplicate-ID checks/);
  assert.match(
    doc,
    /stale source revision analysis, remain in `compareFormatJsTranslationKeyDrift`/,
  );
  assert.doesNotMatch(doc, /Missing translation .* remain in `compareFormatJsTranslationKeyDrift`/);
});
