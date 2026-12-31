import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { URL } from 'node:url';

const require = createRequire(import.meta.url);
const cliRequire = createRequire(require.resolve('@changesets/cli'));
const { parseChangesetFile } = cliRequire('@changesets/parse');
const changeset = new URL('../.changeset/annotation-preflight-continuity.md', import.meta.url);

test(
  'annotation preflight changeset parses both patch releases',
  { skip: !existsSync(changeset) },
  () => {
    const parsed = parseChangesetFile(readFileSync(changeset, 'utf8'));

    assert.deepEqual(parsed.releases, [
      { name: '@ctr/github-app', type: 'patch' },
      { name: '@ctr/review', type: 'patch' },
    ]);
    assert.ok(parsed.summary.length > 0);
  },
);
