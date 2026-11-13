import { describe, expect, it } from 'vitest';
import { createLocalQueue } from '../src/index.js';
const options = {
  endpoint: 'http://127.0.0.1:4566',
  queueUrl: 'http://127.0.0.1:4566/000000000000/owned-test',
  region: 'us-east-1',
  timeoutMs: 2000,
  maxAttempts: 1,
};
describe('explicit synthetic local queue transport', () => {
  it('constructs and closes loopback transport without reaching a service', () => {
    const local = createLocalQueue(options);
    expect(typeof local.queue.send).toBe('function');
    local.close();
    local.close();
  });
  it.each([
    { endpoint: 'http://example.com:4566' },
    { endpoint: 'https://127.0.0.1:4566' },
    { endpoint: 'http://test:secret@127.0.0.1:4566' },
    { endpoint: 'http://127.0.0.1:4566/path' },
    { endpoint: 'http://127.0.0.1:4566/?secret=marker' },
    { queueUrl: 'http://example.com/000000000000/queue' },
    { queueUrl: 'http://127.0.0.1:4567/000000000000/queue' },
    { queueUrl: 'http://127.0.0.1:4566/' },
  ])('fails closed for unsafe or inconsistent local configuration: %j', (override) => {
    expect(() => createLocalQueue({ ...options, ...override })).toThrow(
      'Invalid local queue configuration',
    );
  });
});
