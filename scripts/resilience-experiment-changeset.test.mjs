import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import { test } from 'node:test';

const changesetPath = new URL('../.changeset/resilience-experiment-results.md', import.meta.url);

test('resilience experiment changeset has valid opening frontmatter delimiter', () => {
  const content = readFileSync(changesetPath, 'utf8');

  assert.ok(content.startsWith('---\n'), 'changeset frontmatter must begin with ---');
});
