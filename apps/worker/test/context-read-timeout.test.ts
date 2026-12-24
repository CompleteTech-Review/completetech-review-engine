import { createServer, type Socket } from 'node:net';
import type { KeyService } from '@ctr/evidence';
import { describe, expect, it } from 'vitest';
import { runPersistedMockReview } from '../src/execute-mock.js';

describe('persisted mock shared context checkout', () => {
  it('settles after a stalled PostgreSQL handshake when context loading times out', async () => {
    const sockets = new Set<Socket>();
    let connections = 0;
    const server = createServer((socket) => {
      connections++;
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {});
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      const started = Date.now();
      const failure = await runPersistedMockReview(
        ['22222222-2222-4222-8222-222222222222', 'a'.repeat(40), 'fixture/repo', '1', '--mock'],
        {
          CTR_REVIEW_EXECUTION_MODE: 'mock',
          CTR_MOCK_TENANT_ID: '11111111-1111-4111-8111-111111111111',
          CTR_MOCK_TENANT_DATABASE_URL: `postgres://fixture:secret-canary@127.0.0.1:${address.port}/fixture`,
          CTR_MOCK_TIMEOUT_MS: '50',
        },
        undefined,
        { keys: {} as KeyService, expiresAt: '2099-01-01T00:00:00.000Z' },
      ).catch((error: unknown) => error);
      expect(connections).toBe(1);
      expect(failure).toBeInstanceOf(Error);
      expect(String(failure)).toContain('Shared context load timed out');
      expect(String(failure)).not.toContain('secret-canary');
      expect(Date.now() - started).toBeLessThan(4000);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  }, 10000);
});
