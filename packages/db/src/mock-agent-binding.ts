import { AgentManifestV1Schema } from '@ctr/core';
import { bindAgentManifestToRun, type AgentManifestLoader } from './agent-manifest-binding.js';
import { canonicalManifest } from './agent-manifest-canonical.js';
import type { ValidatedAgentManifestRecord } from './agent-manifest-registry.js';
import type { TenantQueries } from './tenant-database.js';

/** Explicit operator-approved catalog identity. Absence means the feature is disabled. */
export interface MockAgentPin {
  readonly id: string;
  readonly checksum: string;
}

export class MockAgentBindingError extends Error {
  constructor(readonly reason: 'invalid_input' | 'binding_mismatch') {
    super(`Mock agent binding ${reason}`);
    this.name = 'MockAgentBindingError';
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHECKSUM = /^[0-9a-f]{64}$/;
const reference = Object.freeze({ key: 'mock-reviewer', version: '1.0.0' });
// This is the actual legacy definition in @ctr/review, not a replacement V1 manifest.
const legacy = canonicalManifest({
  key: 'mock-reviewer',
  name: 'Mock Reviewer',
  version: '1.0.0',
  disciplines: ['correctness', 'security', 'tests'],
  appliesTo: ['**/*.ts', '**/*.tsx'],
  evidenceLevels: ['static_tool', 'model_inferred'],
  severityMap: { 'security/no-eval': 'blocker', 'tests/missing': 'medium' },
  budgetWeight: 1,
}).canonical;

/**
 * Internal trusted capability. The operator provisions the catalog document and
 * explicitly pins its identity and checksum. The caller supplies the actual
 * executed legacy definition, never a request-provided claim. Abort the checked
 * transaction on every error. Commit a new binding before executing the agent.
 */
export function createMockAgentBinding(registry: AgentManifestLoader, pin: MockAgentPin) {
  let approved: MockAgentPin;
  try {
    approved = canonicalManifest(pin).snapshot as MockAgentPin;
    if (
      Object.keys(approved).sort().join(',') !== 'checksum,id' ||
      !UUID.test(approved.id) ||
      !CHECKSUM.test(approved.checksum) ||
      !registry ||
      typeof registry.load !== 'function'
    )
      throw new Error('invalid');
  } catch {
    throw new MockAgentBindingError('invalid_input');
  }
  async function load(): Promise<ValidatedAgentManifestRecord> {
    const row = await registry.load(reference);
    try {
      if (
        !row ||
        row.id !== approved.id ||
        row.checksum !== approved.checksum ||
        row.key !== reference.key ||
        row.version !== reference.version
      )
        throw new Error('pin');
      const encoded = canonicalManifest(row.document);
      const doc = AgentManifestV1Schema.parse(encoded.snapshot);
      if (
        canonicalManifest(doc).canonical !== encoded.canonical ||
        encoded.checksum !== approved.checksum ||
        row.name !== doc.name ||
        doc.key !== reference.key ||
        doc.version !== reference.version ||
        doc.name !== 'Mock Reviewer' ||
        canonicalManifest(doc.disciplines).canonical !==
          canonicalManifest(['correctness', 'security', 'tests']).canonical ||
        canonicalManifest(doc.applicability.paths).canonical !==
          canonicalManifest(['**/*.ts', '**/*.tsx']).canonical ||
        canonicalManifest(doc.severityMap).canonical !==
          canonicalManifest({ 'security/no-eval': 'blocker', 'tests/missing': 'medium' })
            .canonical ||
        doc.budgetWeight !== 1
      )
        throw new Error('projection');
      return row;
    } catch {
      throw new MockAgentBindingError('binding_mismatch');
    }
  }
  function check(input: {
    readonly tenantId: string;
    readonly runId: string;
    readonly executedAgent: unknown;
  }) {
    try {
      if (
        !UUID.test(input.tenantId) ||
        !UUID.test(input.runId) ||
        canonicalManifest(input.executedAgent).canonical !== legacy
      )
        throw new Error('invalid');
    } catch {
      throw new MockAgentBindingError('binding_mismatch');
    }
  }
  const checkedRegistry: AgentManifestLoader = {
    async load() {
      return load();
    },
  };
  return Object.freeze({
    async bind(
      queries: TenantQueries,
      input: { readonly tenantId: string; readonly runId: string; readonly executedAgent: unknown },
    ) {
      check(input);
      const bound = await bindAgentManifestToRun(queries, checkedRegistry, {
        tenantId: input.tenantId,
        runId: input.runId,
        stage: 'review',
        ...reference,
      });
      return Object.freeze({
        runAgentId: bound.runAgentId,
        manifestId: bound.manifest.id,
        manifestKey: bound.manifest.key,
      });
    },
    async verify(
      queries: TenantQueries,
      input: {
        readonly tenantId: string;
        readonly runId: string;
        readonly runAgentId: string;
        readonly executedAgent: unknown;
        readonly expectedStatus: 'completed' | 'failed' | 'skipped';
      },
    ) {
      check(input);
      if (
        !UUID.test(input.runAgentId) ||
        !['completed', 'failed', 'skipped'].includes(input.expectedStatus)
      )
        throw new MockAgentBindingError('binding_mismatch');
      const manifest = await load();
      const result = await queries.query<{ id: string }>(
        `SELECT a.id FROM review_run_agents a JOIN review_runs r ON r.id=a.review_run_id AND r.tenant_id=a.tenant_id
         WHERE a.tenant_id=$1 AND a.review_run_id=$2 AND a.id=$3 AND a.agent_manifest_id=$4
           AND a.stage='review' AND a.configuration_id IS NULL AND a.fusion_group_id IS NULL AND a.status=$5
         FOR SHARE OF a, r`,
        [input.tenantId, input.runId, input.runAgentId, manifest.id, input.expectedStatus],
      );
      if (result.rows.length !== 1) throw new MockAgentBindingError('binding_mismatch');
      return Object.freeze({
        runAgentId: result.rows[0]!.id,
        manifestId: manifest.id,
        manifestKey: manifest.key,
      });
    },
  });
}
