import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('documents the limits of both scope and repository identity reconciliation', () => {
  const doc = readFileSync(
    new URL('../../../docs/architecture/installation-lifecycle.md', import.meta.url),
    'utf8',
  );
  expect(doc).toContain('## Repository scope acceptance evidence');
  expect(doc).toContain('Immediate prevention requires a');
  expect(doc).toContain('## Repository identity deliveries (#283)');
  expect(doc).toContain('stored organization login is not refreshed');
});
