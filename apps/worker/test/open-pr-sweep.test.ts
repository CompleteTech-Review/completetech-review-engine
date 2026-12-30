import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import {
  createOpenPrSweep,
  type SweepInstallation,
  type SweepHead,
  type SweepResult,
} from '../src/open-pr-sweep.js';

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
    enqueue: vi.fn(
      async (_installation: SweepInstallation, _head: SweepHead) => 'admitted' as const,
    ),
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

  it('continues after an installation field throws', async () => {
    const p = ports();
    p.installations = async function* () {
      yield {
        get tenantId(): string {
          throw Error('bad installation');
        },
        installationId: 'bad',
      };
      yield installation;
    };
    expect(await createOpenPrSweep(p).run()).toEqual({ admitted: 1, reused: 0, failed: 1 });
    expect(p.enqueue).toHaveBeenCalledOnce();
    expect(p.enqueue).toHaveBeenCalledWith(installation, head);
  });

  it('continues after a head field throws', async () => {
    const p = ports();
    p.openHeads = async function* () {
      yield {
        ...head,
        get headSha(): string {
          throw Error('bad head');
        },
      };
      yield head;
    };
    expect(await createOpenPrSweep(p).run()).toEqual({ admitted: 1, reused: 0, failed: 1 });
    expect(p.enqueue).toHaveBeenCalledOnce();
    expect(p.enqueue).toHaveBeenCalledWith(installation, head);
  });

  it('snapshots legacy head getters once before validation and enqueue', async () => {
    const p = ports();
    let repositoryReads = 0;
    p.openHeads = async function* () {
      yield {
        get repositoryId(): string {
          repositoryReads++;
          return repositoryReads === 1 ? 'repo-a' : 'repo-swapped';
        },
        pullNumber: 3,
        headSha: 'a'.repeat(40),
      };
      yield head;
    };

    expect(await createOpenPrSweep(p).run()).toEqual({ admitted: 2, reused: 0, failed: 0 });
    expect(repositoryReads).toBe(1);
    expect(p.enqueue).toHaveBeenNthCalledWith(1, installation, head);
    expect(p.enqueue.mock.calls[0]?.[1]).not.toBe(head);
    expect(Object.isFrozen(p.enqueue.mock.calls[0]?.[1])).toBe(true);
    expect(p.enqueue).toHaveBeenCalledTimes(2);
  });

  it('rejects invalid installation bindings before looking up heads', async () => {
    const p = ports();
    p.installations = async function* () {
      yield { tenantId: 'tenant-a', installationId: '' };
      yield { tenantId: '', installationId: 'installation-a' };
      yield installation;
    };
    const openHeads = vi.fn(async function* (i: SweepInstallation) {
      if (i.installationId) yield head;
    });
    p.openHeads = openHeads;
    expect(await createOpenPrSweep(p).run()).toEqual({ admitted: 1, reused: 0, failed: 2 });
    expect(openHeads).toHaveBeenCalledOnce();
    expect(openHeads).toHaveBeenCalledWith(installation);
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
      const onReportError = vi.fn();
      const sweep = createOpenPrSweep(p);
      const stop = sweep.schedule(100, report, onReportError);
      await vi.advanceTimersByTimeAsync(250);
      expect(p.enqueue).toHaveBeenCalledTimes(2);
      expect(report).toHaveBeenCalledTimes(2);
      expect(onReportError).not.toHaveBeenCalled();
      stop();
      await vi.advanceTimersByTimeAsync(200);
      expect(p.enqueue).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [
      'throws',
      (error: Error) => {
        throw error;
      },
    ],
    ['rejects', (error: Error) => Promise.reject(error)],
  ])(
    'passes an independent sweep result to the fallback when the reporter %s',
    async (_mode, failReport) => {
      vi.useFakeTimers();
      try {
        const p = ports();
        p.enqueue.mockRejectedValueOnce(new Error('admission failed'));
        const error = new Error('report delivery failed');
        const report = vi
          .fn<(result: SweepResult) => void | Promise<void>>()
          .mockImplementationOnce(() => failReport(error));
        const onReportError = vi.fn().mockResolvedValue(undefined);
        const sweep = createOpenPrSweep(p);
        const stop = sweep.schedule(100, report, onReportError);

        await vi.advanceTimersByTimeAsync(100);
        const firstResult = report.mock.calls[0]?.[0];
        expect(firstResult).toEqual({ admitted: 0, reused: 0, failed: 1 });
        expect(onReportError).toHaveBeenCalledOnce();
        expect(onReportError.mock.calls[0]?.[0]).toEqual(firstResult);
        expect(onReportError.mock.calls[0]?.[0]).not.toBe(firstResult);
        expect(onReportError.mock.calls[0]?.[1]).toBe(error);

        await vi.advanceTimersByTimeAsync(100);
        expect(report).toHaveBeenNthCalledWith(2, { admitted: 1, reused: 0, failed: 0 });
        expect(onReportError).toHaveBeenCalledOnce();
        stop();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('keeps a standalone process alive until the first scheduled report', async () => {
    const moduleUrl = new URL('../src/open-pr-sweep.ts', import.meta.url).href;
    const script = `
      import { createOpenPrSweep } from ${JSON.stringify(moduleUrl)};
      const sweep = createOpenPrSweep({
        async *installations() { yield { tenantId: 't', installationId: 'i' }; },
        async *openHeads() { yield { repositoryId: 'r', pullNumber: 1, headSha: 'a'.repeat(40) }; },
        async enqueue() { return 'admitted'; },
      });
      const stop = sweep.schedule(25, result => {
        console.log(JSON.stringify(result));
        stop();
      }, (_result, error) => { throw error; });
    `;
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['--input-type=module', '-e', script],
      {
        timeout: 5000,
      },
    );
    expect(JSON.parse(stdout)).toEqual({ admitted: 1, reused: 0, failed: 0 });
  });

  it.each([
    { mode: 'throws', rejects: false, diagnosticThrows: false },
    { mode: 'rejects', rejects: true, diagnosticThrows: false },
    { mode: 'throws and the diagnostic also fails', rejects: false, diagnosticThrows: true },
  ])(
    'retries admission when the fallback reporter $mode',
    async ({ rejects, diagnosticThrows }) => {
      const moduleUrl = new URL('../src/open-pr-sweep.ts', import.meta.url).href;
      const script = `
      import { createOpenPrSweep } from ${JSON.stringify(moduleUrl)};
      let attempts = 0;
      const sweep = createOpenPrSweep({
        async *installations() { yield { tenantId: 't', installationId: 'i' }; },
        async *openHeads() { yield { repositoryId: 'r', pullNumber: 1, headSha: 'a'.repeat(40) }; },
        async enqueue() {
          if (++attempts === 1) throw new Error('admission failed');
          return 'admitted';
        },
      });
      if (${diagnosticThrows}) {
        console.error = () => { throw new Error('diagnostic sink failed'); };
      }
      const stop = sweep.schedule(25, result => {
        console.log(JSON.stringify(result));
        if (result.failed) return Promise.reject(new Error('report delivery failed'));
        stop();
      }, () => {
        const error = new Error('fallback delivery failed');
        if (${rejects}) return Promise.reject(error);
        throw error;
      });
    `;
      const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        ['--unhandled-rejections=strict', '--input-type=module', '-e', script],
        { timeout: 5000 },
      );
      expect(
        stdout
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line)),
      ).toEqual([
        { admitted: 0, reused: 0, failed: 1 },
        { admitted: 1, reused: 0, failed: 0 },
      ]);
      expect(stderr.trim()).toBe(
        diagnosticThrows ? '' : 'Open PR sweep report and fallback handler both failed',
      );
    },
  );

  it('rejects intervals beyond the Node timer limit', () => {
    const sweep = createOpenPrSweep(ports());
    const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
    try {
      expect(() => sweep.schedule(2_147_483_648, vi.fn(), vi.fn())).toThrow(
        'Invalid sweep interval',
      );
      expect(setIntervalSpy).not.toHaveBeenCalled();
      const stop = sweep.schedule(2_147_483_647, vi.fn(), vi.fn());
      expect(setIntervalSpy).toHaveBeenCalledOnce();
      stop();
    } finally {
      setIntervalSpy.mockRestore();
    }
  });

  it('scopes paged heads, retains partial progress, and recovers after a later page failure', async () => {
    const i1 = { tenantId: 'tenant-a', installationId: 'inst-a' };
    const i2 = { tenantId: 'tenant-b', installationId: 'inst-b' };
    const calls: string[] = [];
    let failLaterPage = true;
    const paged = {
      installationPage: vi.fn(async (after: string | null) => {
        if (after === null) return { installations: [i1], next: 'opaque-install-page' };
        expect(after).toBe('opaque-install-page');
        return { installations: [i2], next: null };
      }),
      repositoryPage: vi.fn(async (i: SweepInstallation, after: string | null) => ({
        installationId: i.installationId,
        repositories:
          after === null
            ? [
                { repositoryId: `${i.installationId}-repo` },
                ...(i.installationId === 'inst-a' ? [{ repositoryId: 'inst-a-repo-2' }] : []),
              ]
            : [],
        next: null,
      })),
      openHeadPage: vi.fn(
        async (i: SweepInstallation, repositoryId: string, after: string | null) => {
          calls.push(`${i.installationId}:${repositoryId}:${after ?? 'first'}`);
          if (repositoryId === 'inst-a-repo' && after === null)
            return {
              repositoryId,
              heads: [{ pullNumber: 1, headSha: 'a'.repeat(40) }],
              next: 'opaque-head-page',
            };
          if (repositoryId === 'inst-a-repo' && after === 'opaque-head-page')
            return { repositoryId, heads: [], next: 'opaque-later-page' };
          if (repositoryId === 'inst-a-repo' && after === 'opaque-later-page' && failLaterPage)
            throw new Error('page unavailable');
          if (repositoryId === 'inst-a-repo')
            return {
              repositoryId,
              heads: [{ pullNumber: 2, headSha: 'b'.repeat(40) }],
              next: null,
            };
          return { repositoryId, heads: [{ pullNumber: 3, headSha: 'c'.repeat(40) }], next: null };
        },
      ),
      enqueue: vi.fn(async (_i: SweepInstallation, h: SweepHead) =>
        h.pullNumber === 3 ? ('reused' as const) : ('admitted' as const),
      ),
    };
    const sweep = createOpenPrSweep(paged);

    expect(await sweep.run()).toEqual({ admitted: 1, reused: 2, failed: 1 });
    expect(paged.enqueue).toHaveBeenCalledTimes(3);
    expect(paged.enqueue).toHaveBeenNthCalledWith(1, i1, {
      repositoryId: 'inst-a-repo',
      pullNumber: 1,
      headSha: 'a'.repeat(40),
    });
    expect(paged.enqueue).toHaveBeenNthCalledWith(2, i1, {
      repositoryId: 'inst-a-repo-2',
      pullNumber: 3,
      headSha: 'c'.repeat(40),
    });
    expect(paged.enqueue).toHaveBeenNthCalledWith(3, i2, {
      repositoryId: 'inst-b-repo',
      pullNumber: 3,
      headSha: 'c'.repeat(40),
    });

    failLaterPage = false;
    expect(await sweep.run()).toEqual({ admitted: 2, reused: 2, failed: 0 });
    expect(paged.enqueue).toHaveBeenCalledTimes(7);
    expect(calls).toContain('inst-a:inst-a-repo:opaque-head-page');
  });

  it('rejects inconsistent page scopes and repeated opaque continuation values', async () => {
    const p = ports();
    const pagePorts = {
      installationPage: async () => ({ installations: [installation], next: null }),
      repositoryPage: async () => ({
        installationId: 'other-installation',
        repositories: [{ repositoryId: 'repo-a' }],
        next: null,
      }),
      openHeadPage: async () => ({ repositoryId: 'repo-a', heads: [], next: null }),
      enqueue: p.enqueue,
    };
    expect(await createOpenPrSweep(pagePorts).run()).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(p.enqueue).not.toHaveBeenCalled();

    const repeated = {
      installationPage: vi.fn(async () => ({ installations: [installation], next: 'same-cursor' })),
      repositoryPage: async () => ({
        installationId: installation.installationId,
        repositories: [],
        next: null,
      }),
      openHeadPage: async () => ({ repositoryId: 'repo-a', heads: [], next: null }),
      enqueue: p.enqueue,
    };
    expect(await createOpenPrSweep(repeated).run()).toEqual({ admitted: 0, reused: 0, failed: 1 });
    expect(repeated.installationPage).toHaveBeenCalledTimes(2);
  });
});
