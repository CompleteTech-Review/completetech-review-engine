import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { URL } from 'node:url';

const require = createRequire(import.meta.url);
const cliRequire = createRequire(require.resolve('@changesets/cli'));
const { parseChangesetFile } = cliRequire('@changesets/parse');
const changeset = new URL('../.changeset/migration-unique-null-semantics.md', import.meta.url);

test('migration unique null semantics changeset parses as an evidence patch', () => {
  const parsed = parseChangesetFile(readFileSync(changeset, 'utf8'));

  assert.deepEqual(parsed.releases, [{ name: '@ctr/evidence', type: 'patch' }]);
  assert.ok(parsed.summary.length > 0);
});
