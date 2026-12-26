import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const document = readFileSync(
  fileURLToPath(new URL('../../../docs/architecture/idempotency-keys.md', import.meta.url)),
  'utf8',
).replace(/\s+/g, ' ');
const handoff =
  document.split('## Consolidated review publication')[1]?.split('## Pending')[0] ?? '';

it('assigns the writer to the live publisher handoff rather than finding history', () => {
  expect(handoff).toContain('live publisher runtime (#403) must implement the GitHub writer');
  expect(handoff).not.toContain('#967');
});

it('distinguishes exact replay from a deliberate update in the live contract', () => {
  expect(handoff).toContain('An exact retry reuses its write key');
  expect(handoff).toContain('reconcile a pending or uncertain outcome with GitHub');
  expect(handoff).toContain('return its existing receipt without another GitHub write');
  expect(handoff).toContain(
    'A deliberate body update is a new logical write with its own stable write key',
  );
  expect(handoff).toContain('targeting the same GitHub review ID');
  expect(handoff).toContain(
    'separately establish that an exact replay causes no additional GitHub write',
  );
  expect(handoff).toContain('a deliberate body update leaves one updated review');
});
