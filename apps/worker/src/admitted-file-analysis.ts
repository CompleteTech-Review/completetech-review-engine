import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import {
  classifyChangedAreas,
  evaluateAdditiveRouter,
  evaluateRoutingFloor,
  scoreDiffRisk,
  selectReviewFiles,
  type DiffRiskRubric,
  type RoutingFloorInput,
} from '@ctr/core';
import {
  openFileAnalysisStore,
  type AdmittedCaptureReader,
  type FileAnalysisRecord,
  type TenantDatabase,
} from '@ctr/db';
import type { PullRequestSnapshot } from '@ctr/github-app';
import { captureBaseReviewFileAttributes } from '@ctr/github-app/base-review-file-attributes';

const sha = /^[0-9a-f]{40}$/;
const digestPattern = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid admitted file analysis');
}
// Object keys are sorted recursively; array order is intentionally retained.
function canonical(value: unknown): string {
  if (value === null || typeof value === 'string' || typeof value === 'boolean')
    return JSON.stringify(value);
  if (typeof value === 'number' && Number.isSafeInteger(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  check(value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype);
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
    .join(',')}}`;
}

type Key = { tenantId: string; runId: string; expectedHeadSha: string };
export type FileAnalysisPolicy = {
  baseSha: string;
  policyDigest: string;
  mandatoryAgents: string[];
  floorAgents: string[];
  sensitivity: string;
  rubric: DiffRiskRubric;
};
export type AdmittedRoutingFacts = Pick<
  RoutingFloorInput,
  'context' | 'conditions' | 'dependencyBot'
> & {
  securityReviewerAgent?: string;
};
export type AdmittedAdditiveRoutingOptions = {
  floorDepth: number;
  eligibleAgentKeys: readonly string[];
  proposal?: unknown;
};

function routingFloorInput(
  selection: FileAnalysisRecord['selection'],
  binding: {
    githubRepositoryId: number;
    pullNumber: number;
    headSha: string;
  },
  trusted: AdmittedRoutingFacts,
) {
  const bot = trusted.dependencyBot;
  if (bot) {
    check(
      bot.scope.repositoryId === String(binding.githubRepositoryId) &&
        bot.scope.pullNumber === binding.pullNumber &&
        bot.scope.headSha === binding.headSha,
    );
  }
  return {
    classification: classifyChangedAreas([...selection.routingPaths]),
    context: trusted.context,
    conditions: trusted.conditions,
    policy: {
      mandatoryAgents: [...selection.requiredAgents],
      ...(trusted.securityReviewerAgent === undefined
        ? {}
        : { securityReviewerAgent: trusted.securityReviewerAgent }),
    },
    ...(bot === undefined ? {} : { dependencyBot: bot }),
  };
}
/** Server-side capability: the caller authorizes tenant and supplies the pinned policy. */
export function createAdmittedFileAnalysis(
  database: TenantDatabase,
  reader: AdmittedCaptureReader,
  objectDirectory: string,
) {
  const store = openFileAnalysisStore(database);
  async function analyze(keyInput: Key, policyInput: FileAnalysisPolicy, signal?: AbortSignal) {
    // Copy trusted inputs before any asynchronous boundary.
    const key = JSON.parse(canonical(keyInput)) as Key;
    const policy = JSON.parse(canonical(policyInput)) as FileAnalysisPolicy;
    check(
      [key.tenantId, key.runId, key.expectedHeadSha, policy.baseSha, policy.policyDigest].every(
        (s) => typeof s === 'string',
      ),
    );
    check(uuid.test(key.tenantId) && uuid.test(key.runId) && sha.test(key.expectedHeadSha));
    check(sha.test(policy.baseSha) && digestPattern.test(policy.policyDigest));
    check(typeof objectDirectory === 'string' && isAbsolute(objectDirectory));
    signal?.throwIfAborted();
    const admitted = await reader.read(key, signal);
    signal?.throwIfAborted();
    const { binding, capture } = admitted;
    check(
      binding &&
        capture &&
        binding.tenantId === key.tenantId &&
        binding.runId === key.runId &&
        binding.headSha === key.expectedHeadSha &&
        binding.app === 'review',
    );
    check(
      [binding.snapshotId, binding.repositoryId, binding.installationId].every(
        (s) => typeof s === 'string',
      ) &&
        uuid.test(binding.snapshotId) &&
        uuid.test(binding.repositoryId) &&
        uuid.test(binding.installationId),
    );
    check(
      [
        binding.pullNumber,
        binding.githubAppId,
        binding.githubInstallationId,
        binding.githubRepositoryId,
      ].every((v) => Number.isSafeInteger(v) && v > 0),
    );
    check(
      [binding.owner, binding.repo].every(
        (v) =>
          typeof v === 'string' && /^[A-Za-z0-9_.-]{1,100}$/.test(v) && v !== '.' && v !== '..',
      ),
    );
    for (const field of [
      'tenantId',
      'runId',
      'snapshotId',
      'repositoryId',
      'pullNumber',
      'headSha',
      'app',
      'installationId',
      'githubAppId',
    ] as const)
      check(capture[field] === binding[field]);
    check(
      typeof capture.document === 'string' &&
        Buffer.byteLength(capture.document) <= 10_485_760 &&
        digestPattern.test(capture.contentHash) &&
        digest(capture.document) === capture.contentHash,
    );
    const document = JSON.parse(capture.document) as Omit<PullRequestSnapshot, 'contentHash'>;
    check(
      document &&
        JSON.stringify(document) === capture.document &&
        Object.keys(document).join(',') ===
          'schemaVersion,app,installationId,repositoryId,owner,repo,pullNumber,headSha,baseSha,mergeBaseSha,files,diff',
    );
    check(
      document.schemaVersion === 1 &&
        document.app === binding.app &&
        document.installationId === binding.githubInstallationId &&
        document.repositoryId === binding.githubRepositoryId &&
        document.owner === binding.owner &&
        document.repo === binding.repo &&
        document.pullNumber === binding.pullNumber &&
        document.headSha === key.expectedHeadSha &&
        document.baseSha === policy.baseSha &&
        typeof document.mergeBaseSha === 'string' &&
        sha.test(document.mergeBaseSha) &&
        typeof document.diff === 'string' &&
        Array.isArray(document.files) &&
        document.files.length <= 300,
    );
    let changedLines = 0;
    for (const file of document.files) {
      check(
        file &&
          Number.isSafeInteger(file.additions) &&
          file.additions >= 0 &&
          Number.isSafeInteger(file.deletions) &&
          file.deletions >= 0 &&
          Number.isSafeInteger(file.changes) &&
          file.changes === file.additions + file.deletions,
      );
      changedLines += file.additions;
      check(Number.isSafeInteger(changedLines));
      changedLines += file.deletions;
      check(Number.isSafeInteger(changedLines));
    }
    const objectPath = await realpath(objectDirectory);
    signal?.throwIfAborted();
    const attributes = await captureBaseReviewFileAttributes(
      objectPath,
      { ...document, contentHash: capture.contentHash },
      signal,
    );
    signal?.throwIfAborted();
    const { contentHash, ...attributeReceipt } = attributes;
    check(
      attributes.version === 'ctr-base-review-attributes-v1' &&
        attributes.selectionVersion === 'ctr-review-files-v1' &&
        attributes.repositoryId === binding.githubRepositoryId &&
        attributes.snapshotContentHash === capture.contentHash &&
        attributes.baseSha === policy.baseSha &&
        attributes.attributeBaseSha === policy.baseSha &&
        attributes.headSha === key.expectedHeadSha &&
        typeof attributes.gitVersion === 'string' &&
        /^git version [0-9][a-zA-Z0-9.+_() -]{0,127}$/.test(attributes.gitVersion) &&
        digestPattern.test(contentHash) &&
        digest(JSON.stringify(attributeReceipt)) === contentHash,
    );
    const expectedFiles = document.files
      .map(({ filename, previousFilename }) => ({
        path: filename,
        ...(previousFilename === undefined ? {} : { previousPath: previousFilename }),
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    check(canonical(attributes.files) === canonical(expectedFiles));
    const selection = selectReviewFiles({
      baseSha: policy.baseSha,
      headSha: key.expectedHeadSha,
      attributeBaseSha: attributes.attributeBaseSha,
      files: expectedFiles,
      attributeOutput: attributes.attributeOutput,
      mandatoryAgents: policy.mandatoryAgents,
      floorAgents: policy.floorAgents,
    });
    const risk = scoreDiffRisk(
      { paths: [...selection.routingPaths], changedLines, sensitivity: policy.sensitivity },
      policy.rubric,
    );
    const rechecked = await reader.read(key, signal);
    signal?.throwIfAborted();
    check(canonical(rechecked) === canonical(admitted));
    const record: FileAnalysisRecord = {
      baseSha: policy.baseSha,
      snapshotHash: capture.contentHash,
      attributesHash: contentHash,
      gitVersion: attributes.gitVersion,
      policyDigest: policy.policyDigest,
      selection,
      risk,
    };
    const inputDigest = digest(
      canonical({
        version: 'ctr-admitted-file-analysis-v1',
        key,
        policy,
        binding,
        snapshotHash: capture.contentHash,
        attributesHash: contentHash,
        gitVersion: attributes.gitVersion,
        selectionVersion: attributes.selectionVersion,
      }),
    );
    const storeKey = {
      tenantId: key.tenantId,
      runId: key.runId,
      snapshotId: binding.snapshotId,
      headSha: key.expectedHeadSha,
      inputDigest,
    };
    const existing = await store.read(storeKey, signal);
    signal?.throwIfAborted();
    if (existing) {
      check(canonical(existing) === canonical(record));
      return { analysis: existing, binding };
    }
    const persisted = await store.record(storeKey, record, signal);
    signal?.throwIfAborted();
    check(canonical(persisted) === canonical(record));
    return { analysis: persisted, binding };
  }
  return {
    async load(key: Key, policy: FileAnalysisPolicy, signal?: AbortSignal) {
      return (await analyze(key, policy, signal)).analysis;
    },
    /** Labels, bot identity, conditions and risk band require trusted admission.
     * The numeric score alone grants no permission or override. */
    async route(
      key: Key,
      policy: FileAnalysisPolicy,
      facts: AdmittedRoutingFacts,
      signal?: AbortSignal,
    ) {
      const trusted = structuredClone(facts);
      const { analysis, binding } = await analyze(key, policy, signal);
      signal?.throwIfAborted();
      const floor = evaluateRoutingFloor(routingFloorInput(analysis.selection, binding, trusted));
      return { analysis, floor };
    },
    /** Offline additive proposal evaluation. The result grants no execution authority. */
    async routeAdditive(
      key: Key,
      policy: FileAnalysisPolicy,
      facts: AdmittedRoutingFacts,
      options: AdmittedAdditiveRoutingOptions,
      signal?: AbortSignal,
    ) {
      const trusted = structuredClone(facts);
      const floorDepth = options.floorDepth;
      const eligibleAgentKeys = structuredClone(options.eligibleAgentKeys);
      const proposal = structuredClone(options.proposal);
      const { analysis, binding } = await analyze(key, policy, signal);
      signal?.throwIfAborted();
      const floor = routingFloorInput(analysis.selection, binding, trusted);
      const decision = evaluateAdditiveRouter({
        floor,
        floorDepth,
        eligibleAgentKeys,
        proposal,
      });
      return { analysis, ...decision };
    },
  };
}
