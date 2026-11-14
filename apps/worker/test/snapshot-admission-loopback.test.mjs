import { fileURLToPath, URL } from 'node:url';
import { execFile } from 'node:child_process';
import process from 'node:process';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { createLoopbackFetch } from './support/snapshot-admission-loopback.mjs';

describe('snapshot admission static CLI preload', () => {
  it('forwards only allowlisted GitHub routes with redirects disabled', () => {
    const productionFetch = vi.fn().mockReturnValue('response');
    const forward = createLoopbackFetch(productionFetch, 'http://127.0.0.1:49152');
    const options = { redirect: 'manual', headers: { authorization: 'synthetic' } };
    const path = `/repos/owner/repo/compare/${'a'.repeat(40)}...${'b'.repeat(40)}?per_page=1`;
    expect(forward(`https://api.github.com${path}`, options)).toBe('response');
    expect(productionFetch).toHaveBeenCalledExactlyOnceWith(
      new URL(`http://127.0.0.1:49152${path}`),
      options,
    );
    for (const url of [
      'https://other.example/app',
      'https://api.github.com/not-allowlisted',
      'https://api.github.com/app?unexpected=true',
      'https://api.github.com/app#fragment',
      'https://user:password@api.github.com/app',
    ]) {
      expect(() => forward(url, options)).toThrow('Unexpected synthetic route');
    }
    for (const options of [undefined, {}, { redirect: 'follow' }]) {
      expect(() => forward('https://api.github.com/app', options)).toThrow(
        'Unexpected synthetic route',
      );
    }
    expect(productionFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    undefined,
    'https://127.0.0.1:49152',
    'http://other.example:49152',
    'http://127.0.0.1:49152@other.example',
    'http://127.0.0.1:49152/path',
    'http://127.0.0.1:49152?query',
    'http://127.0.0.1:49152#fragment',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
    'http://127.0.0.1:49152/";globalThis.injected=true;//',
  ])('rejects invalid destination data %s before forwarding', (origin) => {
    const productionFetch = vi.fn();
    expect(() => createLoopbackFetch(productionFetch, origin)).toThrow();
    expect(productionFetch).not.toHaveBeenCalled();
  });

  it('loads the actual static preload in a child and treats origin text as data', async () => {
    const preload = fileURLToPath(
      new URL('./support/snapshot-admission-preload.mjs', import.meta.url),
    );
    const run = (origin) =>
      promisify(execFile)(process.execPath, ['--import', preload, '--eval', ''], {
        env: { ...process.env, CTR_SNAPSHOT_TEST_LOOPBACK_ORIGIN: origin },
        timeout: 5000,
      });
    await expect(run('http://127.0.0.1:49152')).resolves.toMatchObject({ stdout: '', stderr: '' });
    await expect(run('http://127.0.0.1:49152/";process.exit(0);//')).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('Invalid synthetic origin'),
    });
  });
});
