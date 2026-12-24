import type * as FsPromises from 'node:fs/promises';
import { vi, describe, expect, it } from 'vitest';
import type { createAgentManifestRegistry } from '../src/agent-manifest-registry.js';
import { registerSpecialists } from '../src/register-specialists.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof FsPromises>();
  return {
    ...real,
    readFile: async (path: URL, encoding: BufferEncoding) => {
      const text = await real.readFile(path, encoding);
      if (path.toString().endsWith('agent-ship-ready.v1.json')) {
        const input = JSON.parse(text) as Record<string, unknown>;
        input['scope'] = 'x'.repeat(1_100_000);
        return JSON.stringify(input);
      }
      return text;
    },
  };
});

describe('specialist inventory preflight', () => {
  it('validates even the last declaration against canonical limits before any writes', async () => {
    const register = vi.fn();
    const registry = { register } as unknown as ReturnType<typeof createAgentManifestRegistry>;
    await expect(registerSpecialists(registry)).rejects.toThrow();
    expect(register).not.toHaveBeenCalled();
  });
});
