import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import type { EvidenceArtifactBinding } from '@ctr/db';
import type { TrustedToolProvenance } from './sarif.js';
import { EvidenceRuntimeError, type EvidenceRuntime } from './runtime.js';
import { selectIngest, selectedReport } from './ingest-selection.js';
import { indexChangedLines, type ChangedFile } from './changed-lines.js';

/** Reads at most limit + 1 bytes even when a regular file grows after stat. */
export async function readBounded(path: string, limit: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > limit)
      throw new EvidenceRuntimeError('invalid');
    const buffer = Buffer.alloc(limit + 1);
    let total = 0;
    while (total <= limit) {
      const { bytesRead } = await file.read(buffer, total, buffer.length - total);
      if (bytesRead === 0) return buffer.subarray(0, total);
      total += bytesRead;
    }
    buffer.fill(0);
    throw new EvidenceRuntimeError('invalid');
  } finally {
    await file.close();
  }
}

interface Manifest {
  version: 1;
  binding: EvidenceArtifactBinding;
  source: {
    repository: string;
    runId: string;
    artifactId: string;
    headSha: string;
    member: string;
  };
  report: { format: string; origin?: string; size: number; sha256: string };
}

/** Manifest is supplied and verified by the authorized operator, not by the artifact. */
function validateManifest(value: Manifest, binding: EvidenceArtifactBinding): void {
  const source = value?.source;
  const report = value?.report;
  if (
    value?.version !== 1 ||
    !value.binding ||
    (['tenantId', 'reviewRunId', 'artifactId', 'headSha'] as const).some(
      (key) => value.binding[key] !== binding[key],
    ) ||
    !source ||
    typeof source.repository !== 'string' ||
    !/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(source.repository) ||
    source.repository.split('/').some((part) => part === '.' || part === '..') ||
    typeof source.runId !== 'string' ||
    !/^[1-9][0-9]{0,19}$/.test(source.runId) ||
    typeof source.artifactId !== 'string' ||
    !/^[1-9][0-9]{0,19}$/.test(source.artifactId) ||
    source.headSha !== binding.headSha ||
    typeof source.member !== 'string' ||
    source.member.length > 1024 ||
    !/^[A-Za-z0-9_.\-/]+$/.test(source.member) ||
    source.member.split('/').some((part) => !part || part === '.' || part === '..') ||
    !report ||
    !Number.isSafeInteger(report.size) ||
    report.size < 1 ||
    typeof report.sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(report.sha256) ||
    typeof report.format !== 'string'
  )
    throw new EvidenceRuntimeError('invalid');
}

export interface WorkflowReceipt {
  status: 'ready';
  binding: EvidenceArtifactBinding;
  source: Manifest['source'];
  report: { format: string; size: number; sha256: string; origin?: string };
}

/** Local operator command; caller authorizes binding, source and provenance. */
export async function runWorkflowArtifactCommand(
  runtime: EvidenceRuntime,
  input: {
    manifestPath: string;
    reportPath: string;
    changesPath?: string;
    binding: EvidenceArtifactBinding;
    expiresAt: string;
    provenance: TrustedToolProvenance;
  },
  signal?: AbortSignal,
): Promise<WorkflowReceipt> {
  const raw = await readBounded(input.manifestPath, 16_384);
  let manifest: Manifest;
  try {
    manifest = JSON.parse(raw.toString('utf8')) as Manifest;
  } catch {
    throw new EvidenceRuntimeError('invalid');
  } finally {
    raw.fill(0);
  }
  validateManifest(manifest, input.binding);
  const format = manifest.report.format;
  const args =
    format === 'sarif'
      ? []
      : [
          format,
          input.changesPath ?? '',
          ...(manifest.report.origin === undefined ? [] : [manifest.report.origin]),
        ];
  if (format === 'sarif' && (input.changesPath || manifest.report.origin !== undefined))
    throw new EvidenceRuntimeError('invalid');
  const selection = selectIngest(args);
  if (manifest.report.size > selection.limit) throw new EvidenceRuntimeError('invalid');
  let changes: readonly ChangedFile[] = [];
  if (selection.kind !== 'sarif') {
    const rawChanges = await readBounded(selection.changesPath, 1024 * 1024);
    try {
      changes = JSON.parse(rawChanges.toString('utf8')) as ChangedFile[];
      indexChangedLines(changes);
    } catch {
      throw new EvidenceRuntimeError('invalid');
    } finally {
      rawChanges.fill(0);
    }
  }
  const bytes = await readBounded(input.reportPath, selection.limit);
  try {
    const digest = createHash('sha256').update(bytes).digest();
    if (
      bytes.byteLength !== manifest.report.size ||
      !timingSafeEqual(digest, Buffer.from(manifest.report.sha256, 'hex'))
    )
      throw new EvidenceRuntimeError('invalid');
    const common = {
      binding: input.binding,
      expiresAt: input.expiresAt,
      provenance: input.provenance,
    };
    await runtime.ingest(
      selection.kind === 'sarif'
        ? { ...common, sarif: bytes }
        : { ...common, report: selectedReport(selection, bytes, changes) },
      signal,
    );
    return {
      status: 'ready',
      binding: {
        tenantId: input.binding.tenantId,
        reviewRunId: input.binding.reviewRunId,
        artifactId: input.binding.artifactId,
        headSha: input.binding.headSha,
      },
      source: {
        repository: manifest.source.repository,
        runId: manifest.source.runId,
        artifactId: manifest.source.artifactId,
        headSha: manifest.source.headSha,
        member: manifest.source.member,
      },
      report: {
        format,
        size: bytes.byteLength,
        sha256: digest.toString('hex'),
        ...(manifest.report.origin === undefined ? {} : { origin: manifest.report.origin }),
      },
    };
  } finally {
    bytes.fill(0);
  }
}
