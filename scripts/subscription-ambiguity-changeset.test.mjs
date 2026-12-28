import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { URL } from 'node:url';

const changeset = new URL('../.changeset/subscription-ambiguity.md', import.meta.url);

test(
  'subscription ownership capability is released as a minor change',
  { skip: !existsSync(changeset) },
  () => {
    const content = readFileSync(changeset, 'utf8');
    assert.match(content, /^---\r?\n['"]@ctr\/core['"]:\s*minor\r?\n---/);
  },
);
