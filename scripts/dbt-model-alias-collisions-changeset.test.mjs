import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { URL } from 'node:url';
import assert from 'node:assert/strict';

const require = createRequire(import.meta.url);
const changesetsRequire = createRequire(require.resolve('@changesets/cli/package.json'));
const { parseChangesetFile } = changesetsRequire('@changesets/parse');

test('dbt model alias changeset parses its evidence release', () => {
  const contents = readFileSync(
    new URL('../.changeset/dbt-model-alias-collisions.md', import.meta.url),
    'utf8',
  );
  const parsed = parseChangesetFile(contents);
  assert.deepEqual(parsed.releases, [{ name: '@ctr/evidence', type: 'minor' }]);
  assert.match(parsed.summary, /dbt model relations/);
});
