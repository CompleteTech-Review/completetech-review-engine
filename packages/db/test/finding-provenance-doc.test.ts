import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('cites the tests for vote insertion and linked invocation changes separately', () => {
  const doc = readFileSync(
    new URL('../../../docs/architecture/finding-provenance.md', import.meta.url),
    'utf8',
  );
  const introduction = doc.split('## Pipeline status')[0]!;
  expect(introduction).toMatch(
    /`packages\/db\/test\/migrations\.test\.ts`[\s\S]*same-run invocation produced under a different agent manifest/,
  );
  expect(introduction).toMatch(
    /`packages\/db\/test\/normalized-findings\.pg\.test\.ts`[\s\S]*invocation linked to a retained vote cannot be deleted or moved to another or a\s+null review run/,
  );
});
