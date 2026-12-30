import {
  loadContextEvidenceSection,
  type TrustedContextEvidenceSource,
} from './context-evidence-source.js';
import {
  resolveSharedPrContextArtifact,
  type SharedPrContextArtifactRepository,
  type SharedPrContextRunBinding,
} from './shared-pr-context-artifact.js';
import { observeSymbolFile, SymbolFileError } from './symbol-file-observer.js';

const SHA256 = /^[0-9a-f]{64}$/;
const REQUIREMENTS_UNKNOWN_KEYS = [
  'formatVersion',
  'status',
  'tenantId',
  'runId',
  'snapshotId',
  'headSha',
] as const;
const REQUIREMENTS_COMPLETE_KEYS = [
  'formatVersion',
  'status',
  'tenantId',
  'runId',
  'snapshotId',
  'headSha',
  'sourceId',
  'sourceDigest',
  'items',
] as const;
const REQUIREMENT_ITEM_KEYS = ['id', 'text'] as const;

/** This interface must be implemented by the admitted-capture reader, not request data. */
export interface TrustedSharedContextReader {
  read(
    request: { tenantId: string; runId: string; expectedHeadSha: string },
    signal?: AbortSignal,
  ): Promise<{
    binding: SharedPrContextRunBinding;
    capture: { document: string; contentHash: string };
  }>;
}

/** Optional server-composed loader for the v1 linked-requirements section. */
export interface TrustedSharedContextRequirementsLoader {
  load(
    binding: Readonly<{
      tenantId: string;
      runId: string;
      snapshotId: string;
      headSha: string;
    }>,
    signal?: AbortSignal,
  ): Promise<unknown>;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === expected.length &&
    keys.every((key) => typeof key === 'string' && expected.includes(key))
  );
}

function isValidText(value: unknown, maxBytes: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    Buffer.byteLength(value, 'utf8') <= maxBytes &&
    !value.includes(String.fromCharCode(0)) &&
    !/[\uD800-\uDFFF]/u.test(value)
  );
}

function validateRequirementsSection(
  raw: unknown,
  expectedBinding: {
    formatVersion: 1;
    tenantId: string;
    runId: string;
    snapshotId: string;
    headSha: string;
  },
) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Shared context requirements section rejected');
  }
  const section = raw as Record<string, unknown>;
  if (
    section.formatVersion !== expectedBinding.formatVersion ||
    section.tenantId !== expectedBinding.tenantId ||
    section.runId !== expectedBinding.runId ||
    section.snapshotId !== expectedBinding.snapshotId ||
    section.headSha !== expectedBinding.headSha
  ) {
    throw new Error('Shared context requirements binding rejected');
  }
  if (section.status === 'unknown') {
    if (!hasExactKeys(section, REQUIREMENTS_UNKNOWN_KEYS)) {
      throw new Error('Shared context requirements section rejected');
    }
    return { ...expectedBinding, status: 'unknown' as const };
  }
  if (section.status !== 'complete' || !hasExactKeys(section, REQUIREMENTS_COMPLETE_KEYS)) {
    throw new Error('Shared context requirements section rejected');
  }
  if (
    !isValidText(section.sourceId, 256) ||
    typeof section.sourceDigest !== 'string' ||
    !SHA256.test(section.sourceDigest) ||
    !Array.isArray(section.items) ||
    section.items.length > 1000
  ) {
    throw new Error('Shared context requirements section rejected');
  }
  const seen = new Set<string>();
  const items = Array.from(section.items, (rawItem) => {
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
      throw new Error('Shared context requirements item rejected');
    }
    const item = rawItem as Record<string, unknown>;
    if (
      !hasExactKeys(item, REQUIREMENT_ITEM_KEYS) ||
      !isValidText(item.id, 256) ||
      !isValidText(item.text, 16384) ||
      seen.has(item.id)
    ) {
      throw new Error('Shared context requirements item rejected');
    }
    seen.add(item.id);
    return { id: item.id, text: item.text };
  });
  return {
    ...expectedBinding,
    status: 'complete' as const,
    sourceId: section.sourceId,
    sourceDigest: section.sourceDigest,
    items,
  };
}

/** Resolve a run's immutable context, rechecking capture authority on every use. */
export async function consumeSharedPrContext(
  reader: TrustedSharedContextReader,
  repository: SharedPrContextArtifactRepository,
  request: { tenantId: string; runId: string; expectedHeadSha: string; budgetBytes: number },
  signal?: AbortSignal,
  requirementsLoader?: TrustedSharedContextRequirementsLoader,
  evidenceSource?: TrustedContextEvidenceSource,
) {
  signal?.throwIfAborted();
  const admitted = await reader.read(
    {
      tenantId: request.tenantId,
      runId: request.runId,
      expectedHeadSha: request.expectedHeadSha,
    },
    signal,
  );
  signal?.throwIfAborted();
  if (
    admitted.binding.tenantId !== request.tenantId ||
    admitted.binding.runId !== request.runId ||
    admitted.binding.headSha !== request.expectedHeadSha
  )
    throw new Error('Shared context run binding rejected');
  const { binding, capture } = admitted;
  const artifact = await resolveSharedPrContextArtifact(
    repository,
    { binding, budgetBytes: request.budgetBytes },
    async () => {
      signal?.throwIfAborted();
      const document = JSON.parse(capture.document) as {
        files: Array<{ filename: string; status: string; content: string | null }>;
      };
      const sectionBinding = {
        formatVersion: 1 as const,
        tenantId: binding.tenantId,
        runId: binding.runId,
        snapshotId: binding.snapshotId,
        headSha: binding.headSha,
      };
      const requirements = requirementsLoader
        ? validateRequirementsSection(
            await requirementsLoader.load(
              Object.freeze({
                tenantId: binding.tenantId,
                runId: binding.runId,
                snapshotId: binding.snapshotId,
                headSha: binding.headSha,
              }),
              signal,
            ),
            sectionBinding,
          )
        : { ...sectionBinding, status: 'unknown' as const };
      signal?.throwIfAborted();
      const evidence = await loadContextEvidenceSection(
        Object.freeze({
          tenantId: binding.tenantId,
          runId: binding.runId,
          snapshotId: binding.snapshotId,
          headSha: binding.headSha,
        }),
        evidenceSource,
        signal,
      );
      signal?.throwIfAborted();
      const items: Array<{
        id: string;
        file: string;
        label: string;
        startLine: number;
        endLine: number;
      }> = [];
      // Bounded top-level TypeScript-family observations; unsupported files and declarations
      // remain unknown, so even an empty observation is explicitly partial.
      let attempted = 0;
      for (const file of document.files) {
        signal?.throwIfAborted();
        if (
          file.status === 'removed' ||
          file.content === null ||
          !/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file.filename)
        )
          continue;
        if (attempted++ >= 20) break;
        try {
          const observation = await observeSymbolFile(
            {
              tenantId: binding.tenantId,
              runId: binding.runId,
              snapshotId: binding.snapshotId,
              headSha: binding.headSha,
              captureContentHash: capture.contentHash,
              path: file.filename,
              content: file.content,
            },
            signal,
          );
          signal?.throwIfAborted();
          items.push(
            ...observation.symbols.map(({ id, file, label, startLine, endLine }) => ({
              id,
              file,
              label,
              startLine,
              endLine,
            })),
          );
        } catch (error) {
          signal?.throwIfAborted();
          if (!(error instanceof SymbolFileError)) throw error;
        }
        if (items.length > 1000) throw new Error('Shared context symbol limit exceeded');
      }
      signal?.throwIfAborted();
      return {
        capture,
        auxiliary: {
          symbols: {
            ...sectionBinding,
            status: 'partial',
            sourceId: 'typescript-top-level-head-files-v1',
            sourceDigest: capture.contentHash,
            items,
          },
          requirements,
          evidence,
        },
      };
    },
    signal,
  );
  signal?.throwIfAborted();
  const payload = JSON.parse(
    artifact.encodedContext.slice('ctr-shared-pr-context-v1\n'.length),
  ) as { captureContentHash?: unknown };
  if (payload.captureContentHash !== capture.contentHash)
    throw new Error('Shared context capture binding rejected');
  return artifact;
}
