import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { URL } from 'node:url';

const require = createRequire(import.meta.url);
const cliRequire = createRequire(require.resolve('@changesets/cli'));
const { parseChangesetFile } = cliRequire('@changesets/parse');

test('parameter content loss changeset parses as an evidence patch', () => {
  const content = readFileSync(
    new URL('../.changeset/openapi-parameter-content-loss.md', import.meta.url),
    'utf8',
  );
  const parsed = parseChangesetFile(content);
  assert.deepEqual(parsed.releases, [{ name: '@ctr/evidence', type: 'patch' }]);
  assert.ok(parsed.summary.length > 0);
});
