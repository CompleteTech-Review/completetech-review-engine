import { describe, expect, it, vi } from 'vitest';
import { createOpenPrSweep, type SweepInstallation } from '../src/open-pr-sweep.js';

const installation = { tenantId: 'tenant-a', installationId: 'installation-a' };
const head = { repositoryId: 'repo-a', pullNumber: 3, headSha: 'a'.repeat(40) };

function ports() {
  return {
    installations: async function* () {
      yield installation;
    },
    openHeads: async function* (_installation: SweepInstallation) {
      yield head;
    },
    enqueue: vi.fn(async () => 'admitted' as const),
  };
}

describe('open PR sweep', () => {
  it('visits every supplied installation and head and passes the authoritative binding to admission', async () => {
    const p = ports();
    p.installations = async function* () {
      yield installation;
      yield { tenantId: 'tenant-b', installationId: 'installation-b' };
    };
    const sweep = createOpenPrSweep(p);
    expect(await sweep.run()).toEqual({ admitted: 2, reused: 0, failed: 0 });
    expect(p.enqueue).toHaveBeenCalledWith(installation, head);
    expect(p.enqueue).toHaveBeenCalledWith(
      { tenantId: 'tenant-b', installationId: 'installation-b' },
      head,
    );
  });

  it('records reuse and isolates head and installation failures', async () => {
    const p = ports();
    p.installations = async function* () {
      yield installation;
      yield { tenantId: 'tenant-b', installationId: 'installation-b' };
    };
    p.openHeads = async function* (i) {
      if (i.tenantId === 'tenant-b') throw Error('inventory');
      yield head;
      yield { ...head, pullNumber: 4 };
    };
    p.enqueue = vi.fn().mockResolvedValueOnce('reused').mockRejectedValueOnce(Error('admission'));
    expect(await createOpenPrSweep(p).run()).toEqual({ admitted: 0, reused: 1, failed: 2 });
  });

  it('rejects malformed heads without calling admission', async () => {
    const p = ports();
    p.openHeads = async function* () {
      yield { ...head, headSha: 'invalid' };
    };
    expect(await createOpenPrSweep(p).run()).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(p.enqueue).not.toHaveBeenCalled();
  });

  it('reports incomplete installation enumeration', async () => {
    const p = ports();
    p.installations = async function* () {
      yield installation;
      throw Error('inventory');
    };
    expect(await createOpenPrSweep(p).run()).toEqual({ admitted: 1, reused: 0, failed: 1 });
  });

  it('does not overlap scheduled or manual sweeps', async () => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const p = ports();
    p.enqueue = vi.fn(async () => {
      await wait;
      return 'admitted' as const;
    });
    const sweep = createOpenPrSweep(p);
    const first = sweep.run();
    await vi.waitFor(() => expect(p.enqueue).toHaveBeenCalledOnce());
    await expect(sweep.run()).rejects.toThrow('already running');
    release();
    await first;
    expect(await sweep.run()).toEqual({ admitted: 1, reused: 0, failed: 0 });
  });

  it('runs periodically and can stop the timer', async () => {
    vi.useFakeTimers();
    try {
      const p = ports();
      const report = vi.fn();
      const sweep = createOpenPrSweep(p);
      const stop = sweep.schedule(100, report);
      await vi.advanceTimersByTimeAsync(250);
      expect(p.enqueue).toHaveBeenCalledTimes(2);
      expect(report).toHaveBeenCalledTimes(2);
      stop();
      await vi.advanceTimersByTimeAsync(200);
      expect(p.enqueue).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
