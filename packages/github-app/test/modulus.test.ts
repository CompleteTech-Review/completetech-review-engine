import { generateKeyPairSync } from 'node:crypto';
import type * as Crypto from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

// Only the parser's modulus metadata is simulated; the generated RSA key is 2048 bits.
vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof Crypto>();
  return {
    ...actual,
    createPrivateKey: (...args: Parameters<typeof actual.createPrivateKey>) => {
      const key = actual.createPrivateKey(...args);
      Object.defineProperty(key, 'asymmetricKeyDetails', { value: { modulusLength: 1024 } });
      return key;
    },
  };
});

import { listInternal } from '../src/client.js';

it('rejects a parsed RSA modulus below 2048 bits before a request', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ctr-modulus-test-'));
  try {
    const path = join(dir, 'synthetic.pem');
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
    await writeFile(path, pair.privateKey.export({ format: 'pem', type: 'pkcs8' }), {
      mode: 0o600,
    });
    const transport = vi.fn(async () => new Response('[]'));
    await expect(
      listInternal(
        'review',
        { CTR_REVIEW_APP_CLIENT_ID: 'synthetic', CTR_REVIEW_APP_PRIVATE_KEY_PATH: path },
        transport,
      ),
    ).rejects.toMatchObject({ reason: 'configuration' });
    expect(transport).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
