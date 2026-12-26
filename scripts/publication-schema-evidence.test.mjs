import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import test from 'node:test';
import { URL } from 'node:url';

const evidence = await readFile(
  new URL('../docs/architecture/publication-schema-evidence.md', import.meta.url),
  'utf8',
);

test('feedback handoff records the storage requirements and links to the detailed contract', async () => {
  assert.match(
    evidence,
    /\[GitHub app feedback requirements\]\(\.\.\/\.\.\/packages\/github-app\/README\.md#feedback-signals\)/,
  );
  assert.match(evidence, /`override` and `suggestion_applied`/);
  assert.match(evidence, /require a finding (?:link|for captured feedback)/);
  await access(new URL('../packages/github-app/README.md', import.meta.url));
});

test('retention handoff links to the single-relationship and transitive rehearsals separately', async () => {
  assert.match(
    evidence,
    /\[single-relationship rehearsal\]\(\.\.\/operations\/history-retention-rehearsal\.md#single-relationship-rehearsal\)/,
  );
  assert.match(
    evidence,
    /\[transitive catalog inventory rehearsal\]\(\.\.\/operations\/history-retention-rehearsal\.md#transitive-catalog-inventory-rehearsal\)/,
  );

  const rehearsal = await readFile(
    new URL('../docs/operations/history-retention-rehearsal.md', import.meta.url),
    'utf8',
  );
  assert.match(rehearsal, /^## Single-relationship rehearsal$/m);
  assert.match(rehearsal, /^## Transitive catalog inventory rehearsal$/m);
});
