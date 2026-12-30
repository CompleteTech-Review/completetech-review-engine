import { describe, expect, it, vi } from 'vitest';
import { createOpenPrSweep, type SweepInstallation } from '../src/open-pr-sweep.js';

describe('open PR sweep binding validation', () => {
  it('isolates invalid async inventory rows and recovers on the next pass', async () => {
    const validInstallation = {
      tenantId: 'tenant:opaque/α',
      installationId: 'installation:opaque/β',
    };
    const validHeads = [
      { repositoryId: 'repo:opaque/γ', pullNumber: 8, headSha: 'a'.repeat(40) },
      { repositoryId: 'repo:opaque/δ', pullNumber: 9, headSha: 'b'.repeat(40) },
    ];
    let recovered = false;
    const openHeads = vi.fn(async function* (installation: SweepInstallation) {
      expect(installation).toEqual(validInstallation);
      if (!recovered) {
        yield { repositoryId: '   ', pullNumber: 10, headSha: 'c'.repeat(40) };
        yield { repositoryId: ' repo:padded ', pullNumber: 11, headSha: 'd'.repeat(40) };
      }
      yield* validHeads;
    });
    const enqueue = vi
      .fn()
      .mockResolvedValueOnce('admitted' as const)
      .mockResolvedValueOnce('reused' as const)
      .mockResolvedValue('reused' as const);
    const installations = vi.fn(async function* () {
      if (!recovered) {
        yield { tenantId: '   ', installationId: 'installation:bad-tenant' };
        yield { tenantId: 'tenant:bad-installation', installationId: ' installation:padded ' };
      }
      yield validInstallation;
    });
    const sweep = createOpenPrSweep({ installations, openHeads, enqueue });

    expect(await sweep.run()).toEqual({ admitted: 1, reused: 1, failed: 4 });
    expect(installations).toHaveBeenCalledOnce();
    expect(openHeads).toHaveBeenCalledOnce();
    expect(openHeads).toHaveBeenCalledWith(validInstallation);
    expect(enqueue).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenNthCalledWith(1, validInstallation, validHeads[0]);
    expect(enqueue).toHaveBeenNthCalledWith(2, validInstallation, validHeads[1]);

    recovered = true;
    expect(await sweep.run()).toEqual({ admitted: 0, reused: 2, failed: 0 });
    expect(installations).toHaveBeenCalledTimes(2);
    expect(openHeads).toHaveBeenCalledTimes(2);
    expect(enqueue).toHaveBeenCalledTimes(4);
    expect(enqueue).toHaveBeenNthCalledWith(3, validInstallation, validHeads[0]);
    expect(enqueue).toHaveBeenNthCalledWith(4, validInstallation, validHeads[1]);
  });
});
