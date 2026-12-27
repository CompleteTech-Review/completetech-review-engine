import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type {
  EvidenceArtifactBinding,
  EvidenceArtifactMetadata,
  EvidenceMetadataStore,
} from '@ctr/db';
import { openEnvelope, sealEnvelope, type EnvelopeContext, type KeyService } from './envelope.js';
import { normalizeSarif, SARIF_MAX_BYTES, type TrustedToolProvenance } from './sarif.js';
import { normalizeJunit, JUNIT_MAX_BYTES, type JunitOptions } from './junit.js';
import { normalizeCoverage, COVERAGE_MAX_BYTES, type CoverageOptions } from './coverage.js';
import { normalizeToolJson, TOOL_JSON_MAX_BYTES, type ToolJsonOptions } from './json-normalizer.js';
import type { ChangedFile } from './changed-lines.js';
import type { AdmittedToolSnapshot } from './tool-pack-runner.js';

type EvidenceReport =
  | {
      kind: 'junit';
      bytes: Uint8Array;
      changedFiles: readonly ChangedFile[];
      options?: JunitOptions;
    }
  | {
      kind: 'coverage';
      bytes: Uint8Array;
      changedFiles: readonly ChangedFile[];
      options: CoverageOptions;
    }
  | {
      kind: 'tool-json';
      bytes: Uint8Array;
      changedFiles: readonly ChangedFile[];
      options: ToolJsonOptions;
    };

export interface ToolPackPins {
  readonly toolId: string;
  readonly version: string;
  readonly normalizer: 'sarif' | 'junit' | 'lcov' | 'cobertura-xml' | 'eslint-json' | 'vitest-json';
  readonly configurationRef: string;
  readonly snapshot: AdmittedToolSnapshot;
}

type EvidenceInput = {
  binding: EvidenceArtifactBinding;
  expiresAt: string;
  provenance: TrustedToolProvenance;
  toolPack?: ToolPackPins;
} & ({ sarif: Uint8Array; report?: never } | { sarif?: never; report: EvidenceReport });

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{40}$/;
const DIGEST = /^[a-f0-9]{64}$/;
export const digest = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

export class EvidenceRuntimeError extends Error {
  constructor(readonly reason: 'invalid' | 'conflict' | 'unavailable' | 'denied' | 'cancelled') {
    super(`Evidence ${reason}`);
    this.name = 'EvidenceRuntimeError';
  }
}

export interface EvidenceObjectStore {
  /** Conditional creation; existing bytes must never be overwritten. */
  putIfAbsent(key: string, bytes: Uint8Array, signal?: AbortSignal): Promise<'created' | 'exists'>;
  read(key: string, signal?: AbortSignal): Promise<Uint8Array | undefined>;
}

export interface EvidenceRuntimeOptions {
  metadata: EvidenceMetadataStore;
  objects: EvidenceObjectStore;
  keys: KeyService;
  capabilityKey: Uint8Array;
  /** Trusted deployment origin; HTTP is supported only on IPv4 loopback. */
  downloadOrigin: string;
  now?: () => number;
}

function binding(value: EvidenceArtifactBinding): EvidenceArtifactBinding {
  if (
    !value ||
    typeof value.tenantId !== 'string' ||
    typeof value.reviewRunId !== 'string' ||
    typeof value.artifactId !== 'string' ||
    typeof value.headSha !== 'string' ||
    !UUID.test(value.tenantId) ||
    !UUID.test(value.reviewRunId) ||
    !UUID.test(value.artifactId) ||
    !SHA.test(value.headSha)
  )
    throw new EvidenceRuntimeError('invalid');
  return {
    tenantId: value.tenantId,
    reviewRunId: value.reviewRunId,
    headSha: value.headSha,
    artifactId: value.artifactId,
  };
}

function checkedPins(
  input: EvidenceInput,
  authorized: EvidenceArtifactBinding,
): ToolPackPins | undefined {
  const pins = input.toolPack;
  if (pins === undefined) return undefined;
  const snapshot = pins?.snapshot;
  const format = !input.report
    ? 'sarif'
    : input.report.kind === 'junit'
      ? 'junit'
      : input.report.options?.format;
  if (
    !pins ||
    typeof pins.toolId !== 'string' ||
    pins.toolId.length > 64 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(pins.toolId) ||
    typeof pins.version !== 'string' ||
    pins.version.length > 64 ||
    !/^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/.test(pins.version) ||
    typeof pins.configurationRef !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(pins.configurationRef) ||
    !['sarif', 'junit', 'lcov', 'cobertura-xml', 'eslint-json', 'vitest-json'].includes(
      pins.normalizer,
    ) ||
    pins.normalizer !== format ||
    (pins.normalizer === 'eslint-json' && pins.toolId !== 'eslint') ||
    (pins.normalizer === 'vitest-json' && pins.toolId !== 'vitest') ||
    (input.report?.kind === 'tool-json' && input.report.options.origin !== 'executed') ||
    input.provenance?.tier !== 0 ||
    pins.toolId !== input.provenance.toolName ||
    pins.version !== input.provenance.toolVersion ||
    !snapshot ||
    snapshot.tenantId !== authorized.tenantId ||
    snapshot.reviewRunId !== authorized.reviewRunId ||
    snapshot.headSha !== authorized.headSha ||
    typeof snapshot.snapshotId !== 'string' ||
    !UUID.test(snapshot.snapshotId) ||
    typeof snapshot.contentHash !== 'string' ||
    !DIGEST.test(snapshot.contentHash)
  )
    throw new EvidenceRuntimeError('invalid');
  return {
    toolId: pins.toolId,
    version: pins.version,
    normalizer: pins.normalizer,
    configurationRef: pins.configurationRef,
    snapshot: {
      tenantId: snapshot.tenantId,
      reviewRunId: snapshot.reviewRunId,
      headSha: snapshot.headSha,
      snapshotId: snapshot.snapshotId,
      contentHash: snapshot.contentHash,
    },
  };
}

function context(row: EvidenceArtifactMetadata): EnvelopeContext {
  return { ...binding(row), plaintextDigest: row.plaintextDigest, expiresAt: row.expiresAt };
}

export function artifactObjectKey(value: EvidenceArtifactBinding): string {
  const checked = binding(value);
  return `tenants/${checked.tenantId}/runs/${checked.reviewRunId}/${checked.headSha}/${checked.artifactId}.json`;
}

/** Callers authorize bindings and tool provenance before invoking this runtime. */
export function createEvidenceRuntime(options: EvidenceRuntimeOptions) {
  if (
    !(options.capabilityKey instanceof Uint8Array) ||
    options.capabilityKey.byteLength < 32 ||
    options.capabilityKey.byteLength > 64
  )
    throw new EvidenceRuntimeError('invalid');
  let origin: URL;
  try {
    origin = new URL(options.downloadOrigin);
  } catch {
    throw new EvidenceRuntimeError('invalid');
  }
  if (
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    origin.pathname !== '/' ||
    !(
      origin.protocol === 'https:' ||
      (origin.protocol === 'http:' && origin.hostname === '127.0.0.1')
    )
  )
    throw new EvidenceRuntimeError('invalid');
  const downloadOrigin = origin.origin;
  const secret = Buffer.from(options.capabilityKey);
  const now = options.now ?? Date.now;
  let closed = false;
  const check = (signal?: AbortSignal) => {
    if (closed) throw new EvidenceRuntimeError('unavailable');
    if (signal?.aborted) throw new EvidenceRuntimeError('cancelled');
  };
  const sign = (payload: string) =>
    createHmac('sha256', secret).update(payload).digest('base64url');
  const protect = async <T>(
    operation: () => Promise<T>,
    signal?: AbortSignal,
    discard?: (value: T) => void,
  ): Promise<T> => {
    try {
      check(signal);
      const result = await operation();
      try {
        check(signal);
      } catch (error) {
        discard?.(result);
        throw error;
      }
      return result;
    } catch (error) {
      if (signal?.aborted) throw new EvidenceRuntimeError('cancelled');
      if (error instanceof EvidenceRuntimeError) throw error;
      if (error && typeof error === 'object' && 'reason' in error && error.reason === 'conflict')
        throw new EvidenceRuntimeError('conflict');
      throw new EvidenceRuntimeError('unavailable');
    }
  };
  const readVerified = async (row: EvidenceArtifactMetadata, signal?: AbortSignal) => {
    const object = await options.objects.read(artifactObjectKey(row), signal);
    check(signal);
    if (!object || (row.cipherDigest !== null && digest(object) !== row.cipherDigest))
      throw new EvidenceRuntimeError('unavailable');
    const plaintext = await openEnvelope(object, context(row), options.keys, signal);
    try {
      check(signal);
      if (plaintext.byteLength !== row.plaintextBytes)
        throw new EvidenceRuntimeError('unavailable');
      return { plaintext, cipherDigest: digest(object) };
    } catch (error) {
      plaintext.fill(0);
      throw error;
    }
  };

  return {
    async ingest(input: EvidenceInput, signal?: AbortSignal): Promise<EvidenceArtifactMetadata> {
      check(signal);
      const report = input.report;
      if (report && input.sarif !== undefined) throw new EvidenceRuntimeError('invalid');
      const bytes = report ? report.bytes : input.sarif;
      const maxBytes = report
        ? report.kind === 'junit'
          ? JUNIT_MAX_BYTES
          : report.kind === 'coverage'
            ? COVERAGE_MAX_BYTES
            : report.kind === 'tool-json'
              ? TOOL_JSON_MAX_BYTES
              : 0
        : SARIF_MAX_BYTES;
      if (!(bytes instanceof Uint8Array)) throw new EvidenceRuntimeError('invalid');
      const sourceBytes = bytes.byteLength;
      if (sourceBytes < 1 || sourceBytes > maxBytes) throw new EvidenceRuntimeError('invalid');
      const authorized = binding(input.binding);
      const toolPack = checkedPins(input, authorized);
      const expiry = Date.parse(input.expiresAt);
      if (
        !Number.isFinite(expiry) ||
        new Date(expiry).toISOString() !== input.expiresAt ||
        expiry <= now() ||
        expiry > now() + 30 * 86_400_000
      )
        throw new EvidenceRuntimeError('invalid');
      let plaintext: Buffer;
      try {
        // Bound the allocation before copying caller-owned input. A fixed-length
        // view also cannot grow if its underlying resizable buffer changes.
        const source = Buffer.from(new Uint8Array(bytes.buffer, bytes.byteOffset, sourceBytes));
        try {
          const normalized = !report
            ? normalizeSarif(source, input.provenance)
            : report.kind === 'junit'
              ? normalizeJunit(source, input.provenance, report.changedFiles, report.options)
              : report.kind === 'coverage'
                ? normalizeCoverage(source, input.provenance, report.changedFiles, report.options)
                : normalizeToolJson(source, input.provenance, report.changedFiles, report.options);
          plaintext = Buffer.from(
            JSON.stringify({
              schemaVersion: 1,
              sourceDigest: digest(source),
              ...normalized,
              ...(toolPack ? { toolPack } : {}),
            }),
          );
        } finally {
          source.fill(0);
        }
        if (plaintext.byteLength > 4 * 1024 * 1024) throw new EvidenceRuntimeError('invalid');
      } catch {
        throw new EvidenceRuntimeError('invalid');
      }
      const reservation = {
        ...authorized,
        expiresAt: input.expiresAt,
        plaintextDigest: digest(plaintext),
        plaintextBytes: plaintext.byteLength,
      };
      try {
        return await protect(async () => {
          // The durable pending receipt exists before any object can be created.
          const row = await options.metadata.reserve(reservation, signal);
          check(signal);
          if (row.status === 'ready') {
            const verified = await readVerified(row, signal);
            verified.plaintext.fill(0);
            if (Date.parse(row.expiresAt) <= now()) throw new EvidenceRuntimeError('denied');
            return row;
          }
          const key = artifactObjectKey(authorized);
          // Retry an uncertain write by inspecting the immutable existing object.
          let object = await options.objects.read(key, signal);
          check(signal);
          if (!object) {
            const candidate = await sealEnvelope(plaintext, context(row), options.keys, signal);
            check(signal);
            await options.objects.putIfAbsent(key, candidate, signal);
            check(signal);
            object = await options.objects.read(key, signal);
          }
          check(signal);
          if (!object) throw new EvidenceRuntimeError('unavailable');
          const verified = await openEnvelope(object, context(row), options.keys, signal);
          try {
            check(signal);
            if (
              verified.byteLength !== plaintext.byteLength ||
              !timingSafeEqual(verified, plaintext)
            )
              throw new EvidenceRuntimeError('conflict');
          } finally {
            verified.fill(0);
          }
          if (Date.parse(row.expiresAt) <= now()) throw new EvidenceRuntimeError('denied');
          const ready = await options.metadata.finalize(authorized, digest(object), signal);
          check(signal);
          if (Date.parse(ready.expiresAt) <= now()) throw new EvidenceRuntimeError('denied');
          return ready;
        }, signal);
      } finally {
        plaintext.fill(0);
      }
    },

    async issueDownload(
      authorizedBinding: EvidenceArtifactBinding,
      ttlSeconds = 60,
      signal?: AbortSignal,
    ): Promise<string> {
      const authorized = binding(authorizedBinding);
      if (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 60)
        throw new EvidenceRuntimeError('invalid');
      return protect(async () => {
        const row = await options.metadata.find(authorized, signal);
        check(signal);
        const issuedAt = Math.floor(now() / 1000);
        if (!row || row.status !== 'ready' || Date.parse(row.expiresAt) <= now())
          throw new EvidenceRuntimeError('denied');
        const expires = Math.min(
          issuedAt + ttlSeconds,
          Math.floor(Date.parse(row.expiresAt) / 1000),
        );
        if (expires <= issuedAt || !row.cipherDigest || !DIGEST.test(row.cipherDigest))
          throw new EvidenceRuntimeError('denied');
        const payload = Buffer.from(
          JSON.stringify({
            version: 1,
            ...authorized,
            cipherDigest: row.cipherDigest,
            issuedAt,
            expires,
          }),
        ).toString('base64url');
        return `${downloadOrigin}/evidence/download?cap=${payload}.${sign(payload)}`;
      }, signal);
    },

    async download(
      url: string,
      authorizedBinding: EvidenceArtifactBinding,
      signal?: AbortSignal,
    ): Promise<Uint8Array> {
      const authorized = binding(authorizedBinding);
      return protect(
        async () => {
          if (typeof url !== 'string' || url.length > 2048)
            throw new EvidenceRuntimeError('denied');
          let parsed: URL;
          try {
            parsed = new URL(url);
          } catch {
            throw new EvidenceRuntimeError('denied');
          }
          if (
            parsed.origin !== downloadOrigin ||
            parsed.pathname !== '/evidence/download' ||
            parsed.username ||
            parsed.password ||
            parsed.hash ||
            [...parsed.searchParams.keys()].join() !== 'cap'
          )
            throw new EvidenceRuntimeError('denied');
          const token = parsed.searchParams.get('cap') ?? '';
          const [payload, signature, extra] = token.split('.');
          if (
            !payload ||
            !signature ||
            extra !== undefined ||
            !/^[A-Za-z0-9_-]+$/.test(payload) ||
            !/^[A-Za-z0-9_-]{43}$/.test(signature)
          )
            throw new EvidenceRuntimeError('denied');
          const expected = sign(payload);
          if (!timingSafeEqual(Buffer.from(signature), Buffer.from(expected)))
            throw new EvidenceRuntimeError('denied');
          let claims: Record<string, unknown>;
          try {
            claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<
              string,
              unknown
            >;
          } catch {
            throw new EvidenceRuntimeError('denied');
          }
          if (
            !claims ||
            claims.version !== 1 ||
            !Number.isInteger(claims.issuedAt) ||
            !Number.isInteger(claims.expires) ||
            (claims.issuedAt as number) > Math.floor(now() / 1000) ||
            (claims.expires as number) <= Math.floor(now() / 1000) ||
            (claims.expires as number) - (claims.issuedAt as number) > 60 ||
            Object.entries(authorized).some(([key, value]) => claims[key] !== value)
          )
            throw new EvidenceRuntimeError('denied');
          const row = await options.metadata.find(authorized, signal);
          check(signal);
          if (
            !row ||
            row.status !== 'ready' ||
            row.cipherDigest !== claims.cipherDigest ||
            Date.parse(row.expiresAt) <= now()
          )
            throw new EvidenceRuntimeError('denied');
          const result = await readVerified(row, signal);
          try {
            check(signal);
            if (
              (claims.expires as number) <= Math.floor(now() / 1000) ||
              Date.parse(row.expiresAt) <= now()
            )
              throw new EvidenceRuntimeError('denied');
            return result.plaintext;
          } catch (error) {
            result.plaintext.fill(0);
            throw error;
          }
        },
        signal,
        (result) => result.fill(0),
      );
    },

    close() {
      closed = true;
      secret.fill(0);
    },
  };
}

export type EvidenceRuntime = ReturnType<typeof createEvidenceRuntime>;
