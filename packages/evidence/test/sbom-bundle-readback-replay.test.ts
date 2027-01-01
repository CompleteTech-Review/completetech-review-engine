import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  runSupplySnapshotBundle,
  type SupplySnapshotBundlePorts,
  type SupplySnapshotBundleRequest,
} from '../src/supply-snapshot.js';
import { normalizeSarif } from '../src/sarif.js';
import { SUPPLY_SBOM_MAX_BYTES, type SupplySbomIdentity } from '../src/supply-sbom.js';
import {
  verifySupplySbomReadback,
  type SupplySbomReadbackExpectation,
  type SupplySbomReader,
  type SupplySbomReadResult,
} from '../src/supply-sbom-readback.js';
import type { ToolPackPorts } from '../src/tool-pack-runner.js';

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function cloneIdentity(identity: SupplySbomIdentity): SupplySbomIdentity {
  return {
    binding: { ...identity.binding },
    snapshot: { ...identity.snapshot },
    tool: identity.tool,
    version: identity.version,
    configurationRef: identity.configurationRef,
  };
}

function identityKey(identity: SupplySbomIdentity): string {
  return JSON.stringify([
    identity.binding.tenantId,
    identity.binding.reviewRunId,
    identity.binding.artifactId,
    identity.binding.headSha,
    identity.snapshot.snapshotId,
    identity.snapshot.contentHash,
    identity.tool,
    identity.version,
    identity.configurationRef,
  ]);
}

function makeSarifReport(toolId: string, version: string): Uint8Array {
  return Buffer.from(
    JSON.stringify({
      version: '2.1.0',
      runs: [{ tool: { driver: { name: toolId, version } }, results: [] }],
    }),
  );
}

interface RetainedExpectation {
  readonly expectedBytes: Uint8Array;
  readonly expectation: SupplySbomReadbackExpectation;
}

function makeBundleFixture(
  label: 'A' | 'B',
  syftBytes: Uint8Array,
): {
  request: SupplySnapshotBundleRequest;
  retained: RetainedExpectation;
} {
  const isA = label === 'A';
  const tenantId = '11111111-1111-1111-1111-111111111111';
  const reviewRunId = isA
    ? '22222222-2222-2222-2222-222222222221'
    : '22222222-2222-2222-2222-222222222222';
  const headSha = isA ? 'a'.repeat(40) : 'b'.repeat(40);
  const snapshotId = isA
    ? '44444444-4444-4444-4444-444444444441'
    : '44444444-4444-4444-4444-444444444442';
  const contentHash = isA ? 'c'.repeat(64) : 'd'.repeat(64);
  const osvArtifactId = isA
    ? '33333333-3333-3333-3333-333333333331'
    : '33333333-3333-3333-3333-333333333332';
  const trivyArtifactId = isA
    ? '55555555-5555-5555-5555-555555555551'
    : '55555555-5555-5555-5555-555555555552';
  const sbomArtifactId = isA
    ? '66666666-6666-6666-6666-666666666661'
    : '66666666-6666-6666-6666-666666666662';

  const snapshot = { tenantId, reviewRunId, headSha, snapshotId, contentHash };
  const binding = { tenantId, reviewRunId, headSha };
  const sbomIdentity: SupplySbomIdentity = {
    binding: { ...binding, artifactId: sbomArtifactId },
    snapshot: { ...snapshot },
    tool: 'syft',
    version: '1.2.3',
    configurationRef: isA ? 'syft-bundle-a' : 'syft-bundle-b',
  };

  // Independently retain the expected bytes, digest, byte length, and pinned identity before dispatch.
  const expectedBytes = Uint8Array.from(syftBytes);
  const retained: RetainedExpectation = {
    expectedBytes,
    expectation: {
      identity: cloneIdentity(sbomIdentity),
      expectedByteLength: expectedBytes.byteLength,
      expectedSha256: sha256Hex(expectedBytes),
    },
  };

  return {
    request: {
      reports: {
        pack: {
          schemaVersion: 1,
          tools: {
            'osv-scanner': { version: '1.2.3', normalizer: 'sarif' },
            'trivy-filesystem': { version: '4.5.6', normalizer: 'sarif' },
          },
        },
        snapshot: { ...snapshot },
        expiresAt: '2030-01-01T00:00:00.000Z',
        changedFiles: [],
        tools: [
          {
            toolId: 'osv-scanner',
            version: '1.2.3',
            configurationRef: isA ? 'osv-bundle-a' : 'osv-bundle-b',
            binding: { ...binding, artifactId: osvArtifactId },
          },
          {
            toolId: 'trivy-filesystem',
            version: '4.5.6',
            configurationRef: isA ? 'trivy-bundle-a' : 'trivy-bundle-b',
            binding: { ...binding, artifactId: trivyArtifactId },
          },
        ],
      },
      sbom: sbomIdentity,
    },
    retained,
  };
}

interface StoredEntry {
  identity: SupplySbomIdentity;
  bytes: Uint8Array;
  sha256: string;
}

function createInMemorySbomStore() {
  const entries = new Map<string, StoredEntry>();

  const commit = (identity: SupplySbomIdentity, bytes: Uint8Array, sha256: string) => {
    entries.set(identityKey(identity), {
      identity: cloneIdentity(identity),
      bytes: Uint8Array.from(bytes),
      sha256,
    });
  };

  const reader: SupplySbomReader = {
    read: vi.fn(async (input): Promise<SupplySbomReadResult> => {
      const entry = entries.get(identityKey(input.identity));
      if (!entry) return { status: 'missing' };
      return {
        status: 'found',
        identity: cloneIdentity(entry.identity),
        sha256: entry.sha256,
        byteLength: entry.bytes.byteLength,
        bytes: Uint8Array.from(entry.bytes),
      };
    }),
  };

  return { entries, commit, reader };
}

describe('SBOM bundle readback replay integration', () => {
  it('interleaves two bundles with identical Syft bytes, reconciles a lost ack with retained pins, preserves sibling attribution, and never reruns or rewrites', async () => {
    const sharedSyftBytes = Buffer.from(
      '{"bomFormat":"CycloneDX","specVersion":"1.5","components":[]}',
    );
    const sharedDigest = sha256Hex(sharedSyftBytes);
    const base64Marker = sharedSyftBytes.toString('base64');

    const bundleA = makeBundleFixture('A', sharedSyftBytes);
    const bundleB = makeBundleFixture('B', sharedSyftBytes);
    expect(bundleA.retained.expectation.expectedSha256).toBe(sharedDigest);
    expect(bundleB.retained.expectation.expectedSha256).toBe(sharedDigest);
    expect(bundleA.retained.expectation.expectedByteLength).toBe(
      bundleB.retained.expectation.expectedByteLength,
    );

    const store = createInMemorySbomStore();
    const completionOrder: string[] = [];

    const gates = {
      aOsv: deferred<void>(),
      aTrivy: deferred<void>(),
      bOsv: deferred<void>(),
      bTrivy: deferred<void>(),
      aAck: deferred<'ack' | 'lose'>(),
      bAck: deferred<'ack' | 'lose'>(),
    };

    const aCommitted = deferred<void>();
    const bCommitted = deferred<void>();

    const makePorts = (
      label: 'A' | 'B',
      osvGate: Deferred<void>,
      trivyGate: Deferred<void>,
      ackGate: Deferred<'ack' | 'lose'>,
      committed: Deferred<void>,
    ) => {
      const execute = vi.fn<ToolPackPorts['execute']>(async (input) => {
        await (input.toolId === 'osv-scanner' ? osvGate.promise : trivyGate.promise);
        completionOrder.push(`${label}:execute:${input.toolId}`);
        return {
          status: 'succeeded',
          report: makeSarifReport(input.toolId, input.version),
        };
      });

      const ingestedRecords: Array<{
        toolId: string;
        version: string;
        configurationRef: string;
        binding: { tenantId: string; reviewRunId: string; artifactId: string; headSha: string };
        snapshotId: string;
        contentHash: string;
      }> = [];

      const ingest = vi.fn<ToolPackPorts['ingest']>(async (input) => {
        const pack = input.toolPack!;
        ingestedRecords.push({
          toolId: pack.toolId,
          version: pack.version,
          configurationRef: pack.configurationRef,
          binding: { ...input.binding },
          snapshotId: pack.snapshot.snapshotId,
          contentHash: pack.snapshot.contentHash,
        });
        completionOrder.push(`${label}:ingest:${pack.toolId}`);
        return normalizeSarif(input.sarif!, input.provenance) as never;
      });

      const executeSbom = vi.fn<SupplySnapshotBundlePorts['sbom']['execute']>(async (input) => ({
        status: 'succeeded',
        identity: cloneIdentity(input.identity),
        bytes: sharedSyftBytes,
      }));

      const storeSbom = vi.fn<SupplySnapshotBundlePorts['sbom']['store']>(async (input) => {
        store.commit(input.identity, input.bytes, input.sha256);
        committed.resolve();
        const decision = await ackGate.promise;
        completionOrder.push(`${label}:store:${decision}`);
        if (decision === 'lose') {
          throw new Error(`private-timeout-${label}:${base64Marker}`);
        }
        return {
          status: 'stored',
          identity: cloneIdentity(input.identity),
          sha256: input.sha256,
          byteLength: input.bytes.byteLength,
        };
      });

      return {
        ports: {
          reports: { execute, ingest },
          sbom: { execute: executeSbom, store: storeSbom },
        },
        execute,
        ingest,
        executeSbom,
        storeSbom,
        ingestedRecords,
      };
    };

    const portsA = makePorts('A', gates.aOsv, gates.aTrivy, gates.aAck, aCommitted);
    const portsB = makePorts('B', gates.bOsv, gates.bTrivy, gates.bAck, bCommitted);

    const pendingA = runSupplySnapshotBundle(bundleA.request, portsA.ports);
    const pendingB = runSupplySnapshotBundle(bundleB.request, portsB.ports);

    // Wait until both bundles have committed their identical Syft bytes into the shared store.
    await Promise.all([aCommitted.promise, bCommitted.promise]);
    expect(store.entries.size).toBe(2);

    // Interleave report completions and storage acknowledgements across both bundles.
    gates.bOsv.resolve();
    gates.aTrivy.resolve();
    await new Promise((resolve) => setImmediate(resolve));

    gates.bAck.resolve('ack');
    gates.aOsv.resolve();
    await new Promise((resolve) => setImmediate(resolve));

    gates.aAck.resolve('lose');
    gates.bTrivy.resolve();

    const [resultA, resultB] = await Promise.all([pendingA, pendingB]);

    // Mutate caller inputs and original buffer after dispatch to prove independent retention.
    sharedSyftBytes.fill(0);
    (bundleA.request.sbom as { version: string }).version = '9.9.9';
    (bundleB.request.sbom as { version: string }).version = '8.8.8';

    // Bundle A: storage failure stays explicit and hides private errors and bytes.
    expect(resultA.sbom).toEqual({ status: 'failed', reason: 'storage_unavailable' });
    expect(JSON.stringify(resultA)).not.toContain('private-timeout-A');
    expect(JSON.stringify(resultA)).not.toContain(base64Marker);
    expect(resultA.reports.map((report) => report.status)).toEqual(['succeeded', 'succeeded']);

    // Bundle B: receipt matches independently retained identity, digest, and byte length.
    expect(resultB.sbom).toEqual({
      status: 'stored',
      receipt: {
        status: 'stored',
        identity: bundleB.retained.expectation.identity,
        sha256: sharedDigest,
        byteLength: bundleB.retained.expectation.expectedByteLength,
      },
    });
    expect(resultB.reports.map((report) => report.status)).toEqual(['succeeded', 'succeeded']);
    expect(JSON.stringify(resultB)).not.toContain(base64Marker);

    // Verify interleaved ordering actually occurred.
    expect(completionOrder.indexOf('B:store:ack')).toBeLessThan(
      completionOrder.indexOf('A:store:lose'),
    );
    expect(completionOrder).toContain('B:ingest:osv-scanner');
    expect(completionOrder).toContain('A:ingest:trivy-filesystem');

    // Verify sibling reports remain attributable to each bundle's exact snapshot and artifact bindings.
    const expectedAReports = [
      {
        toolId: 'osv-scanner',
        version: '1.2.3',
        configurationRef: 'osv-bundle-a',
        binding: bundleA.request.reports.tools[0]!.binding,
        snapshotId: bundleA.retained.expectation.identity.snapshot.snapshotId,
        contentHash: bundleA.retained.expectation.identity.snapshot.contentHash,
      },
      {
        toolId: 'trivy-filesystem',
        version: '4.5.6',
        configurationRef: 'trivy-bundle-a',
        binding: bundleA.request.reports.tools[1]!.binding,
        snapshotId: bundleA.retained.expectation.identity.snapshot.snapshotId,
        contentHash: bundleA.retained.expectation.identity.snapshot.contentHash,
      },
    ];
    const expectedBReports = [
      {
        toolId: 'osv-scanner',
        version: '1.2.3',
        configurationRef: 'osv-bundle-b',
        binding: bundleB.request.reports.tools[0]!.binding,
        snapshotId: bundleB.retained.expectation.identity.snapshot.snapshotId,
        contentHash: bundleB.retained.expectation.identity.snapshot.contentHash,
      },
      {
        toolId: 'trivy-filesystem',
        version: '4.5.6',
        configurationRef: 'trivy-bundle-b',
        binding: bundleB.request.reports.tools[1]!.binding,
        snapshotId: bundleB.retained.expectation.identity.snapshot.snapshotId,
        contentHash: bundleB.retained.expectation.identity.snapshot.contentHash,
      },
    ];

    expect(portsA.ingestedRecords).toEqual(
      expect.arrayContaining(expectedAReports.map((item) => expect.objectContaining(item))),
    );
    expect(portsB.ingestedRecords).toEqual(
      expect.arrayContaining(expectedBReports.map((item) => expect.objectContaining(item))),
    );

    // Snapshot call counts before readback recovery.
    expect(portsA.execute).toHaveBeenCalledTimes(2);
    expect(portsA.ingest).toHaveBeenCalledTimes(2);
    expect(portsA.executeSbom).toHaveBeenCalledTimes(1);
    expect(portsA.storeSbom).toHaveBeenCalledTimes(1);
    expect(portsB.execute).toHaveBeenCalledTimes(2);
    expect(portsB.ingest).toHaveBeenCalledTimes(2);
    expect(portsB.executeSbom).toHaveBeenCalledTimes(1);
    expect(portsB.storeSbom).toHaveBeenCalledTimes(1);

    // Reconcile both objects using independently retained expectations.
    const verifiedA = await verifySupplySbomReadback(bundleA.retained.expectation, store.reader);
    const verifiedB = await verifySupplySbomReadback(bundleB.retained.expectation, store.reader);

    expect(verifiedA).toEqual({
      status: 'verified',
      receipt: {
        status: 'stored',
        identity: bundleA.retained.expectation.identity,
        sha256: sharedDigest,
        byteLength: bundleA.retained.expectation.expectedByteLength,
      },
    });
    expect(verifiedB).toEqual({
      status: 'verified',
      receipt: {
        status: 'stored',
        identity: bundleB.retained.expectation.identity,
        sha256: sharedDigest,
        byteLength: bundleB.retained.expectation.expectedByteLength,
      },
    });
    expect(Object.isFrozen(verifiedA)).toBe(true);
    expect(Object.isFrozen(verifiedB)).toBe(true);
    if (verifiedA.status === 'verified') {
      expect(verifiedA.receipt).not.toHaveProperty('bytes');
    }
    expect(store.reader.read).toHaveBeenCalledTimes(2);
    expect(store.reader.read).toHaveBeenNthCalledWith(
      1,
      { identity: bundleA.retained.expectation.identity, maxBytes: SUPPLY_SBOM_MAX_BYTES },
      undefined,
    );
    expect(store.reader.read).toHaveBeenNthCalledWith(
      2,
      { identity: bundleB.retained.expectation.identity, maxBytes: SUPPLY_SBOM_MAX_BYTES },
      undefined,
    );

    // Independently confirm retained expected bytes match the stored objects byte-for-byte.
    expect(store.entries.get(identityKey(bundleA.retained.expectation.identity))?.bytes).toEqual(
      bundleA.retained.expectedBytes,
    );
    expect(store.entries.get(identityKey(bundleB.retained.expectation.identity))?.bytes).toEqual(
      bundleB.retained.expectedBytes,
    );

    // Recovery never reruns any scanner or writes again.
    expect(portsA.execute).toHaveBeenCalledTimes(2);
    expect(portsA.ingest).toHaveBeenCalledTimes(2);
    expect(portsA.executeSbom).toHaveBeenCalledTimes(1);
    expect(portsA.storeSbom).toHaveBeenCalledTimes(1);
    expect(portsB.execute).toHaveBeenCalledTimes(2);
    expect(portsB.ingest).toHaveBeenCalledTimes(2);
    expect(portsB.executeSbom).toHaveBeenCalledTimes(1);
    expect(portsB.storeSbom).toHaveBeenCalledTimes(1);
  });

  it('rejects swapped objects between requests with binding_mismatch even when digests and byte lengths match', async () => {
    const sharedSyftBytes = Buffer.from(
      '{"bomFormat":"CycloneDX","specVersion":"1.5","components":[{"name":"pkg"}]}',
    );
    const bundleA = makeBundleFixture('A', sharedSyftBytes);
    const bundleB = makeBundleFixture('B', sharedSyftBytes);
    const store = createInMemorySbomStore();

    const makePorts = (loseAck: boolean) => ({
      reports: {
        execute: vi.fn<ToolPackPorts['execute']>(async (input) => ({
          status: 'succeeded',
          report: makeSarifReport(input.toolId, input.version),
        })),
        ingest: vi.fn<ToolPackPorts['ingest']>(
          async (input) => normalizeSarif(input.sarif!, input.provenance) as never,
        ),
      },
      sbom: {
        execute: vi.fn<SupplySnapshotBundlePorts['sbom']['execute']>(async (input) => ({
          status: 'succeeded',
          identity: cloneIdentity(input.identity),
          bytes: Uint8Array.from(sharedSyftBytes),
        })),
        store: vi.fn<SupplySnapshotBundlePorts['sbom']['store']>(async (input) => {
          store.commit(input.identity, input.bytes, input.sha256);
          if (loseAck) throw new Error('ack lost after commit');
          return {
            status: 'stored',
            identity: cloneIdentity(input.identity),
            sha256: input.sha256,
            byteLength: input.bytes.byteLength,
          };
        }),
      },
    });

    const portsA = makePorts(true);
    const portsB = makePorts(false);
    const [resultA, resultB] = await Promise.all([
      runSupplySnapshotBundle(bundleA.request, portsA),
      runSupplySnapshotBundle(bundleB.request, portsB),
    ]);

    expect(resultA.sbom).toEqual({ status: 'failed', reason: 'storage_unavailable' });
    expect(resultB.sbom.status).toBe('stored');

    // Swap the two stored entries under each other's lookup keys while preserving each entry's own identity.
    const keyA = identityKey(bundleA.retained.expectation.identity);
    const keyB = identityKey(bundleB.retained.expectation.identity);
    const entryA = store.entries.get(keyA)!;
    const entryB = store.entries.get(keyB)!;
    expect(entryA.sha256).toBe(entryB.sha256);
    expect(entryA.bytes.byteLength).toBe(entryB.bytes.byteLength);

    store.entries.set(keyA, entryB);
    store.entries.set(keyB, entryA);

    const readA = await verifySupplySbomReadback(bundleA.retained.expectation, store.reader);
    const readB = await verifySupplySbomReadback(bundleB.retained.expectation, store.reader);

    expect(readA).toEqual({ status: 'unresolved', reason: 'binding_mismatch' });
    expect(readB).toEqual({ status: 'unresolved', reason: 'binding_mismatch' });
    expect(Object.isFrozen(readA)).toBe(true);
    expect(Object.isFrozen(readB)).toBe(true);

    // No scanners were rerun and no writes were reissued.
    expect(portsA.reports.execute).toHaveBeenCalledTimes(2);
    expect(portsA.sbom.execute).toHaveBeenCalledTimes(1);
    expect(portsA.sbom.store).toHaveBeenCalledTimes(1);
    expect(portsB.reports.execute).toHaveBeenCalledTimes(2);
    expect(portsB.sbom.execute).toHaveBeenCalledTimes(1);
    expect(portsB.sbom.store).toHaveBeenCalledTimes(1);
  });

  it('keeps uncommitted storage failure, healthy sibling attribution, and read outages explicit without reruns or rewrites', async () => {
    const sharedSyftBytes = Buffer.from(
      '{"bomFormat":"CycloneDX","specVersion":"1.5","serialNumber":"urn:uuid:1"}',
    );
    const bundleA = makeBundleFixture('A', sharedSyftBytes);
    const bundleB = makeBundleFixture('B', sharedSyftBytes);
    const store = createInMemorySbomStore();

    const ingestedByA: Array<{ toolId: string; artifactId: string; snapshotId: string }> = [];
    const portsA: SupplySnapshotBundlePorts = {
      reports: {
        execute: vi.fn<ToolPackPorts['execute']>(async (input) =>
          input.toolId === 'osv-scanner'
            ? { status: 'succeeded', report: new Uint8Array() }
            : { status: 'succeeded', report: makeSarifReport(input.toolId, input.version) },
        ),
        ingest: vi.fn<ToolPackPorts['ingest']>(async (input) => {
          const pack = input.toolPack!;
          ingestedByA.push({
            toolId: pack.toolId,
            artifactId: input.binding.artifactId,
            snapshotId: pack.snapshot.snapshotId,
          });
          return normalizeSarif(input.sarif!, input.provenance) as never;
        }),
      },
      sbom: {
        execute: vi.fn(async (input) => ({
          status: 'succeeded' as const,
          identity: cloneIdentity(input.identity),
          bytes: Uint8Array.from(sharedSyftBytes),
        })),
        // Fails before committing bytes to the shared store.
        store: vi.fn(async () => {
          throw new Error('storage down before commit');
        }),
      },
    };

    const portsB: SupplySnapshotBundlePorts = {
      reports: {
        execute: vi.fn<ToolPackPorts['execute']>(async (input) => ({
          status: 'succeeded',
          report: makeSarifReport(input.toolId, input.version),
        })),
        ingest: vi.fn<ToolPackPorts['ingest']>(
          async (input) => normalizeSarif(input.sarif!, input.provenance) as never,
        ),
      },
      sbom: {
        execute: vi.fn(async (input) => ({
          status: 'succeeded' as const,
          identity: cloneIdentity(input.identity),
          bytes: Uint8Array.from(sharedSyftBytes),
        })),
        store: vi.fn(async (input) => {
          store.commit(input.identity, input.bytes, input.sha256);
          throw new Error('ack lost after commit');
        }),
      },
    };

    const [resultA, resultB] = await Promise.all([
      runSupplySnapshotBundle(bundleA.request, portsA),
      runSupplySnapshotBundle(bundleB.request, portsB),
    ]);

    // A's invalid scanner report and uncommitted storage failure stay explicit while Trivy stays attributable.
    expect(resultA.reports).toMatchObject([
      { toolId: 'osv-scanner', status: 'failed', reason: 'invalid_report' },
      { toolId: 'trivy-filesystem', status: 'succeeded' },
    ]);
    expect(resultA.sbom).toEqual({ status: 'failed', reason: 'storage_unavailable' });
    expect(ingestedByA).toEqual([
      {
        toolId: 'trivy-filesystem',
        artifactId: bundleA.request.reports.tools[1]!.binding.artifactId,
        snapshotId: bundleA.retained.expectation.identity.snapshot.snapshotId,
      },
    ]);

    // B's lost acknowledgement stays explicit.
    expect(resultB.sbom).toEqual({ status: 'failed', reason: 'storage_unavailable' });

    // Uncommitted A returns not_found.
    expect(await verifySupplySbomReadback(bundleA.retained.expectation, store.reader)).toEqual({
      status: 'unresolved',
      reason: 'not_found',
    });

    // A transient read failure for B returns read_failed (never not_found) without leaking errors.
    const failingReader: SupplySbomReader = {
      read: vi.fn(async () => {
        throw new Error('transient-read-outage');
      }),
    };
    const failedReadB = await verifySupplySbomReadback(bundleB.retained.expectation, failingReader);
    expect(failedReadB).toEqual({ status: 'unresolved', reason: 'read_failed' });
    expect(JSON.stringify(failedReadB)).not.toContain('transient-read-outage');

    // Subsequent successful readback verifies B using its independently retained expectation.
    const recoveredB = await verifySupplySbomReadback(bundleB.retained.expectation, store.reader);
    expect(recoveredB).toEqual({
      status: 'verified',
      receipt: {
        status: 'stored',
        identity: bundleB.retained.expectation.identity,
        sha256: bundleB.retained.expectation.expectedSha256,
        byteLength: bundleB.retained.expectation.expectedByteLength,
      },
    });

    // A tampered equal-length object under B's identity fails with content_mismatch.
    const tampered = Uint8Array.from(bundleB.retained.expectedBytes);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;
    const tamperedReader: SupplySbomReader = {
      read: vi.fn(async () => ({
        status: 'found' as const,
        identity: cloneIdentity(bundleB.retained.expectation.identity),
        sha256: sha256Hex(tampered),
        byteLength: tampered.byteLength,
        bytes: tampered,
      })),
    };
    expect(await verifySupplySbomReadback(bundleB.retained.expectation, tamperedReader)).toEqual({
      status: 'unresolved',
      reason: 'content_mismatch',
    });

    // None of the readback attempts reran scanners or issued another write.
    expect(portsA.reports.execute).toHaveBeenCalledTimes(2);
    expect(portsA.reports.ingest).toHaveBeenCalledTimes(1);
    expect(portsA.sbom.execute).toHaveBeenCalledTimes(1);
    expect(portsA.sbom.store).toHaveBeenCalledTimes(1);
    expect(portsB.reports.execute).toHaveBeenCalledTimes(2);
    expect(portsB.reports.ingest).toHaveBeenCalledTimes(2);
    expect(portsB.sbom.execute).toHaveBeenCalledTimes(1);
    expect(portsB.sbom.store).toHaveBeenCalledTimes(1);
  });
});
