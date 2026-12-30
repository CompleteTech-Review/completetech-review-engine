import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { normalizeSarif } from '../src/sarif.js';
import {
  runSupplySnapshotBundle,
  type SupplySnapshotBundlePorts,
  type SupplySnapshotBundleRequest,
} from '../src/supply-snapshot.js';
import type { SupplySbomStorageAcknowledgment, SupplySbomStoreInput } from '../src/supply-sbom.js';
import type { ToolPackExecution, ToolPackPorts } from '../src/tool-pack-runner.js';

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const admittedSnapshot = {
  tenantId: '11111111-1111-1111-1111-111111111111',
  reviewRunId: '22222222-2222-2222-2222-222222222222',
  headSha: 'a'.repeat(40),
  snapshotId: '44444444-4444-4444-4444-444444444444',
  contentHash: 'b'.repeat(64),
};

const baseBinding = {
  tenantId: admittedSnapshot.tenantId,
  reviewRunId: admittedSnapshot.reviewRunId,
  headSha: admittedSnapshot.headSha,
};

const syntheticSbomBytes = Buffer.from('synthetic-sbom-bytes-for-cancellation-test');
const syntheticSbomSha256 = createHash('sha256').update(syntheticSbomBytes).digest('hex');

function sarifBytes(toolId: string, version: string): Buffer {
  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name: toolId, version } }, results: [] }],
    }),
  );
}

function createMutableRequest(): SupplySnapshotBundleRequest & {
  reports: {
    pack: {
      schemaVersion: 1;
      tools: Record<string, { version: string; normalizer: 'sarif' }>;
    };
    snapshot: {
      tenantId: string;
      reviewRunId: string;
      headSha: string;
      snapshotId: string;
      contentHash: string;
    };
    expiresAt: string;
    changedFiles: Array<{ path: string; lines: Array<{ start: number; end: number }> }>;
    tools: Array<{
      toolId: string;
      version: string;
      configurationRef: string;
      binding: { tenantId: string; reviewRunId: string; artifactId: string; headSha: string };
    }>;
  };
  sbom: {
    binding: { tenantId: string; reviewRunId: string; artifactId: string; headSha: string };
    snapshot: {
      tenantId: string;
      reviewRunId: string;
      headSha: string;
      snapshotId: string;
      contentHash: string;
    };
    tool: 'syft';
    version: string;
    configurationRef: string;
  };
} {
  return {
    reports: {
      pack: {
        schemaVersion: 1,
        tools: {
          'osv-scanner': { version: '1.2.3', normalizer: 'sarif' },
          'trivy-filesystem': { version: '4.5.6', normalizer: 'sarif' },
        },
      },
      snapshot: { ...admittedSnapshot },
      expiresAt: '2030-01-01T00:00:00.000Z',
      changedFiles: [{ path: 'src/index.ts', lines: [{ start: 1, end: 2 }] }],
      tools: [
        {
          toolId: 'osv-scanner',
          version: '1.2.3',
          configurationRef: 'osv-config',
          binding: { ...baseBinding, artifactId: '33333333-3333-3333-3333-333333333333' },
        },
        {
          toolId: 'trivy-filesystem',
          version: '4.5.6',
          configurationRef: 'trivy-config',
          binding: { ...baseBinding, artifactId: '55555555-5555-5555-5555-555555555555' },
        },
      ],
    },
    sbom: {
      binding: { ...baseBinding, artifactId: '66666666-6666-6666-6666-666666666666' },
      snapshot: { ...admittedSnapshot },
      tool: 'syft',
      version: '1.2.3',
      configurationRef: 'syft-config',
    },
  };
}

function mutateRequest(request: ReturnType<typeof createMutableRequest>): void {
  request.reports.snapshot.tenantId = '99999999-9999-9999-9999-999999999999';
  request.reports.snapshot.reviewRunId = '88888888-8888-8888-8888-888888888888';
  request.reports.snapshot.headSha = 'c'.repeat(40);
  request.reports.snapshot.snapshotId = '77777777-7777-7777-7777-777777777777';
  request.reports.snapshot.contentHash = 'd'.repeat(64);
  request.reports.expiresAt = '2099-12-31T23:59:59.000Z';
  request.reports.changedFiles.push({ path: 'src/mutated.ts', lines: [{ start: 10, end: 20 }] });
  request.reports.pack.tools['osv-scanner']!.version = '9.9.9';
  request.reports.tools[0]!.version = '9.9.9';
  request.reports.tools[0]!.configurationRef = 'mutated-osv-config';
  request.reports.tools[0]!.binding.artifactId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  request.reports.tools[1]!.version = '9.9.9';
  request.reports.tools[1]!.configurationRef = 'mutated-trivy-config';
  request.reports.tools[1]!.binding.artifactId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  request.sbom.snapshot.tenantId = '99999999-9999-9999-9999-999999999999';
  request.sbom.snapshot.reviewRunId = '88888888-8888-8888-8888-888888888888';
  request.sbom.snapshot.headSha = 'c'.repeat(40);
  request.sbom.snapshot.snapshotId = '77777777-7777-7777-7777-777777777777';
  request.sbom.snapshot.contentHash = 'd'.repeat(64);
  request.sbom.binding.artifactId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
  request.sbom.version = '9.9.9';
  request.sbom.configurationRef = 'mutated-syft-config';
}

describe('SupplyShield snapshot bundle cancellation', () => {
  it('preserves a stored SBOM receipt and independent scanner outcome when cancelled after SBOM storage', async () => {
    const request = createMutableRequest();
    const expectedSbomIdentity = structuredClone(request.sbom);
    const controller = new AbortController();

    const osvStarted = deferred<void>();
    const trivyStarted = deferred<void>();
    const syftStarted = deferred<void>();
    const storeFinished = deferred<void>();

    const osvResult = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();
    const trivyResult = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();
    const syftResult =
      deferred<Awaited<ReturnType<SupplySnapshotBundlePorts['sbom']['execute']>>>();

    const observedExecutions: ToolPackExecution[] = [];
    const ingestedInputs: Array<Parameters<ToolPackPorts['ingest']>[0]> = [];
    const storedInputs: SupplySbomStoreInput[] = [];

    const execute = vi.fn<ToolPackPorts['execute']>(async (input) => {
      observedExecutions.push(input);
      if (input.toolId === 'osv-scanner') {
        osvStarted.resolve();
        return osvResult.promise;
      }
      trivyStarted.resolve();
      return trivyResult.promise;
    });
    const ingest = vi.fn<ToolPackPorts['ingest']>(async (input) => {
      ingestedInputs.push(input);
      return normalizeSarif(input.sarif!, input.provenance) as never;
    });
    const executeSbom = vi.fn<SupplySnapshotBundlePorts['sbom']['execute']>(async () => {
      syftStarted.resolve();
      return syftResult.promise;
    });
    const storeSbom = vi.fn<SupplySnapshotBundlePorts['sbom']['store']>(async (input) => {
      storedInputs.push(input);
      const acknowledgment: SupplySbomStorageAcknowledgment = {
        status: 'stored',
        identity: input.identity,
        sha256: input.sha256,
        byteLength: input.bytes.byteLength,
      };
      storeFinished.resolve();
      return acknowledgment;
    });

    const pending = runSupplySnapshotBundle(
      request,
      { reports: { execute, ingest }, sbom: { execute: executeSbom, store: storeSbom } },
      controller.signal,
    );

    await Promise.all([osvStarted.promise, trivyStarted.promise, syftStarted.promise]);
    mutateRequest(request);

    // Complete one scanner and store the SBOM before firing cancellation.
    osvResult.resolve({ status: 'succeeded', report: sarifBytes('osv-scanner', '1.2.3') });
    syftResult.resolve({
      status: 'succeeded',
      identity: expectedSbomIdentity,
      bytes: syntheticSbomBytes,
    });
    await storeFinished.promise;
    await vi.waitFor(() => {
      expect(ingest).toHaveBeenCalledTimes(1);
    });

    controller.abort();
    trivyResult.resolve({ status: 'succeeded', report: sarifBytes('trivy-filesystem', '4.5.6') });

    const result = await pending;

    expect(result.sbom).toEqual({
      status: 'stored',
      receipt: {
        status: 'stored',
        identity: expectedSbomIdentity,
        sha256: syntheticSbomSha256,
        byteLength: syntheticSbomBytes.byteLength,
      },
    });
    expect(result.reports).toMatchObject([
      {
        toolId: 'osv-scanner',
        status: 'succeeded',
        receipt: {
          toolId: 'osv-scanner',
          version: '1.2.3',
          normalizer: 'sarif',
          configurationRef: 'osv-config',
          snapshot: admittedSnapshot,
        },
      },
      { toolId: 'trivy-filesystem', status: 'failed', reason: 'cancelled' },
    ]);
    expect(storeSbom).toHaveBeenCalledTimes(1);
    expect(storedInputs[0]?.identity).toEqual(expectedSbomIdentity);
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(ingestedInputs[0]?.toolPack?.snapshot).toEqual(admittedSnapshot);
    expect(ingestedInputs[0]?.binding.artifactId).toBe('33333333-3333-3333-3333-333333333333');
    expect(ingestedInputs[0]?.expiresAt).toBe('2030-01-01T00:00:00.000Z');
    expect(
      observedExecutions.every(
        (entry) => entry.snapshot.snapshotId === admittedSnapshot.snapshotId,
      ),
    ).toBe(true);
    expect(JSON.stringify(result)).not.toContain('synthetic-sbom-bytes-for-cancellation-test');
  });

  it('skips SBOM storage when cancelled before the Syft executor returns', async () => {
    const request = createMutableRequest();
    const expectedSbomIdentity = structuredClone(request.sbom);
    const controller = new AbortController();

    const osvStarted = deferred<void>();
    const trivyStarted = deferred<void>();
    const syftStarted = deferred<void>();

    const osvResult = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();
    const trivyResult = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();
    const syftResult =
      deferred<Awaited<ReturnType<SupplySnapshotBundlePorts['sbom']['execute']>>>();

    const observedExecutions: ToolPackExecution[] = [];
    const execute = vi.fn<ToolPackPorts['execute']>(async (input) => {
      observedExecutions.push(input);
      if (input.toolId === 'osv-scanner') {
        osvStarted.resolve();
        return osvResult.promise;
      }
      trivyStarted.resolve();
      return trivyResult.promise;
    });
    const ingest = vi.fn<ToolPackPorts['ingest']>(
      async (input) => normalizeSarif(input.sarif!, input.provenance) as never,
    );
    const executeSbom = vi.fn<SupplySnapshotBundlePorts['sbom']['execute']>(async () => {
      syftStarted.resolve();
      return syftResult.promise;
    });
    const storeSbom = vi.fn<SupplySnapshotBundlePorts['sbom']['store']>();

    const pending = runSupplySnapshotBundle(
      request,
      { reports: { execute, ingest }, sbom: { execute: executeSbom, store: storeSbom } },
      controller.signal,
    );

    await Promise.all([osvStarted.promise, trivyStarted.promise, syftStarted.promise]);
    mutateRequest(request);

    controller.abort();
    syftResult.resolve({
      status: 'succeeded',
      identity: expectedSbomIdentity,
      bytes: syntheticSbomBytes,
    });
    osvResult.resolve({ status: 'succeeded', report: sarifBytes('osv-scanner', '1.2.3') });
    trivyResult.reject(new Error('trivy aborted'));

    const result = await pending;

    expect(result.sbom).toEqual({ status: 'failed', reason: 'cancelled' });
    expect(result.reports).toEqual([
      { toolId: 'osv-scanner', status: 'failed', reason: 'cancelled' },
      { toolId: 'trivy-filesystem', status: 'failed', reason: 'cancelled' },
    ]);
    expect(storeSbom).not.toHaveBeenCalled();
    expect(ingest).not.toHaveBeenCalled();
    expect(executeSbom).toHaveBeenCalledTimes(1);
    expect(executeSbom.mock.calls[0]?.[0].identity).toEqual(expectedSbomIdentity);
    expect(observedExecutions.map((entry) => entry.snapshot)).toEqual([
      admittedSnapshot,
      admittedSnapshot,
    ]);
    expect(JSON.stringify(result)).not.toContain('synthetic-sbom-bytes-for-cancellation-test');
  });

  it('returns the exact receipt when cancellation fires while storage acknowledgement is in flight', async () => {
    const request = createMutableRequest();
    const expectedSbomIdentity = structuredClone(request.sbom);
    const controller = new AbortController();

    const osvStarted = deferred<void>();
    const trivyStarted = deferred<void>();
    const syftStarted = deferred<void>();
    const storeStarted = deferred<void>();

    const osvResult = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();
    const trivyResult = deferred<Awaited<ReturnType<ToolPackPorts['execute']>>>();
    const syftResult =
      deferred<Awaited<ReturnType<SupplySnapshotBundlePorts['sbom']['execute']>>>();
    const storeAck = deferred<SupplySbomStorageAcknowledgment>();

    const storedInputs: SupplySbomStoreInput[] = [];
    const ingestedInputs: Array<Parameters<ToolPackPorts['ingest']>[0]> = [];

    const execute = vi.fn<ToolPackPorts['execute']>(async (input) => {
      if (input.toolId === 'osv-scanner') {
        osvStarted.resolve();
        return osvResult.promise;
      }
      trivyStarted.resolve();
      return trivyResult.promise;
    });
    const ingest = vi.fn<ToolPackPorts['ingest']>(async (input) => {
      ingestedInputs.push(input);
      return normalizeSarif(input.sarif!, input.provenance) as never;
    });
    const executeSbom = vi.fn<SupplySnapshotBundlePorts['sbom']['execute']>(async () => {
      syftStarted.resolve();
      return syftResult.promise;
    });
    const storeSbom = vi.fn<SupplySnapshotBundlePorts['sbom']['store']>(async (input) => {
      storedInputs.push(input);
      storeStarted.resolve();
      return storeAck.promise;
    });

    const pending = runSupplySnapshotBundle(
      request,
      { reports: { execute, ingest }, sbom: { execute: executeSbom, store: storeSbom } },
      controller.signal,
    );

    await Promise.all([osvStarted.promise, trivyStarted.promise, syftStarted.promise]);
    mutateRequest(request);

    // Let one scanner ingest and Syft enter the in-flight storage write.
    osvResult.resolve({ status: 'succeeded', report: sarifBytes('osv-scanner', '1.2.3') });
    syftResult.resolve({
      status: 'succeeded',
      identity: expectedSbomIdentity,
      bytes: syntheticSbomBytes,
    });
    await storeStarted.promise;
    await vi.waitFor(() => {
      expect(ingest).toHaveBeenCalledTimes(1);
    });

    controller.abort();

    // Complete the in-flight storage acknowledgement and the remaining scanner after abort.
    storeAck.resolve({
      status: 'stored',
      identity: expectedSbomIdentity,
      sha256: syntheticSbomSha256,
      byteLength: syntheticSbomBytes.byteLength,
    });
    trivyResult.resolve({ status: 'succeeded', report: sarifBytes('trivy-filesystem', '4.5.6') });

    const result = await pending;

    expect(result.sbom).toEqual({
      status: 'stored',
      receipt: {
        status: 'stored',
        identity: expectedSbomIdentity,
        sha256: syntheticSbomSha256,
        byteLength: syntheticSbomBytes.byteLength,
      },
    });
    expect(result.reports).toMatchObject([
      {
        toolId: 'osv-scanner',
        status: 'succeeded',
        receipt: {
          toolId: 'osv-scanner',
          version: '1.2.3',
          normalizer: 'sarif',
          configurationRef: 'osv-config',
          snapshot: admittedSnapshot,
        },
      },
      { toolId: 'trivy-filesystem', status: 'failed', reason: 'cancelled' },
    ]);
    expect(storeSbom).toHaveBeenCalledTimes(1);
    expect(storedInputs[0]?.identity).toEqual(expectedSbomIdentity);
    expect(storedInputs[0]?.sha256).toBe(syntheticSbomSha256);
    expect(storedInputs[0]?.bytes.byteLength).toBe(syntheticSbomBytes.byteLength);
    expect(ingest).toHaveBeenCalledTimes(1);
    expect(ingestedInputs[0]?.toolPack?.snapshot).toEqual(admittedSnapshot);
    expect(ingestedInputs[0]?.binding.artifactId).toBe('33333333-3333-3333-3333-333333333333');
    expect(ingestedInputs[0]?.expiresAt).toBe('2030-01-01T00:00:00.000Z');
    expect(JSON.stringify(result)).not.toContain('synthetic-sbom-bytes-for-cancellation-test');
  });
});
