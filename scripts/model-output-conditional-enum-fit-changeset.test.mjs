import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { URL } from 'node:url';

const require = createRequire(import.meta.url);
const cliRequire = createRequire(require.resolve('@changesets/cli'));
const { parseChangesetFile } = cliRequire('@changesets/parse');
const changeset = new URL('../.changeset/model-output-conditional-enum-fit.md', import.meta.url);

test(
  'conditional enum fit changeset declares the evidence minor release',
  { skip: !existsSync(changeset) },
  () => {
    const parsed = parseChangesetFile(readFileSync(changeset, 'utf8'));
    assert.deepEqual(parsed.releases, [{ name: '@ctr/evidence', type: 'minor' }]);
    assert.ok(parsed.summary.length > 0);
  },
);
