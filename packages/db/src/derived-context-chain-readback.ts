import {
  createDerivedContextReadbackReader,
  type DerivedContextReadback,
} from './derived-context-readback.js';
import type { TenantDatabase } from './tenant-database.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_CHAIN_LENGTH = 64;

export interface DerivedContextChainNode {
  readonly id: string;
  readonly encodedBytes: Uint8Array;
}

export interface DerivedContextChainReadbackRequest {
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly rootId: string;
  readonly chain: readonly DerivedContextChainNode[];
}

export interface DerivedContextChainReadback {
  readonly tenantId: string;
  readonly runId: string;
  readonly headSha: string;
  readonly rootId: string;
  readonly repositoryId: string;
  readonly pullRequestId: string;
  readonly pullRequestNumber: number;
  readonly commitSnapshotId: string;
  readonly snapshots: readonly DerivedContextReadback[];
}

interface SnapshotNode {
  readonly id: string;
  readonly encodedBytes: Uint8Array;
}

/** Internal only: caller must authorize the tenant and supply an independently trusted root ID and retained bytes. */
export function createDerivedContextChainReadbackReader(database: TenantDatabase) {
  const readbackReader = createDerivedContextReadbackReader(database);
  return Object.freeze({
    async read(
      request: DerivedContextChainReadbackRequest,
      signal?: AbortSignal,
    ): Promise<DerivedContextChainReadback> {
      try {
        if (!request || typeof request !== 'object') throw new Error();
        const tenantId = request.tenantId;
        const runId = request.runId;
        const headSha = request.headSha;
        const rootId = request.rootId;
        const rawChain = request.chain;

        if (
          !UUID.test(tenantId) ||
          !UUID.test(runId) ||
          !UUID.test(rootId) ||
          !SHA.test(headSha) ||
          !Array.isArray(rawChain) ||
          rawChain.length < 1 ||
          rawChain.length > MAX_CHAIN_LENGTH
        ) {
          throw new Error();
        }

        // Snapshot chain structure and mutable caller buffers before any asynchronous work.
        const seen = new Set<string>([rootId]);
        const nodes: SnapshotNode[] = [];
        for (let i = 0; i < rawChain.length; i += 1) {
          const item = rawChain[i];
          if (!item || typeof item !== 'object') throw new Error();
          const id = item.id;
          const rawBytes = item.encodedBytes;
          if (
            !UUID.test(id) ||
            seen.has(id) ||
            !(rawBytes instanceof Uint8Array) ||
            rawBytes.byteLength < 1 ||
            rawBytes.byteLength > MAX_BYTES
          ) {
            throw new Error();
          }
          seen.add(id);
          nodes.push({ id, encodedBytes: Uint8Array.from(rawBytes) });
        }

        signal?.throwIfAborted();

        const verified: DerivedContextReadback[] = [];
        let expectedParentId = rootId;
        let anchor:
          | {
              repositoryId: string;
              pullRequestId: string;
              pullRequestNumber: number;
              commitSnapshotId: string;
            }
          | undefined;

        for (const node of nodes) {
          signal?.throwIfAborted();
          const entry = await readbackReader.read(
            {
              tenantId,
              runId,
              headSha,
              id: node.id,
              expectedParentId,
              encodedBytes: node.encodedBytes,
            },
            signal,
          );
          if (
            entry.id !== node.id ||
            entry.tenantId !== tenantId ||
            entry.runId !== runId ||
            entry.headSha !== headSha ||
            entry.parentId !== expectedParentId ||
            !SHA256.test(entry.contentHash) ||
            !UUID.test(entry.repositoryId) ||
            !UUID.test(entry.pullRequestId) ||
            !UUID.test(entry.commitSnapshotId) ||
            !Number.isInteger(entry.pullRequestNumber) ||
            entry.pullRequestNumber < 1
          ) {
            throw new Error();
          }
          if (!anchor) {
            anchor = {
              repositoryId: entry.repositoryId,
              pullRequestId: entry.pullRequestId,
              pullRequestNumber: entry.pullRequestNumber,
              commitSnapshotId: entry.commitSnapshotId,
            };
          } else if (
            entry.repositoryId !== anchor.repositoryId ||
            entry.pullRequestId !== anchor.pullRequestId ||
            entry.pullRequestNumber !== anchor.pullRequestNumber ||
            entry.commitSnapshotId !== anchor.commitSnapshotId
          ) {
            throw new Error();
          }
          signal?.throwIfAborted();
          verified.push(
            Object.freeze({
              id: entry.id,
              tenantId: entry.tenantId,
              runId: entry.runId,
              headSha: entry.headSha,
              parentId: entry.parentId,
              repositoryId: entry.repositoryId,
              pullRequestId: entry.pullRequestId,
              pullRequestNumber: entry.pullRequestNumber,
              commitSnapshotId: entry.commitSnapshotId,
              contentHash: entry.contentHash,
            }),
          );
          expectedParentId = node.id;
        }

        if (!anchor || verified.length !== nodes.length) throw new Error();
        signal?.throwIfAborted();

        return Object.freeze({
          tenantId,
          runId,
          headSha,
          rootId,
          repositoryId: anchor.repositoryId,
          pullRequestId: anchor.pullRequestId,
          pullRequestNumber: anchor.pullRequestNumber,
          commitSnapshotId: anchor.commitSnapshotId,
          snapshots: Object.freeze(verified),
        });
      } catch {
        throw new Error('Derived context chain readback unavailable');
      }
    },
  });
}
