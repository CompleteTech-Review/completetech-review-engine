import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('migration transitive view impact changeset has valid frontmatter delimiters', async () => {
  const changeset = await readFile(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../.changeset/migration-transitive-view-impact.md',
    ),
    'utf8',
  );

  assert.match(changeset, /^---\r?\n/);
  assert.match(changeset, /\r?\n---\r?\n/);
});
