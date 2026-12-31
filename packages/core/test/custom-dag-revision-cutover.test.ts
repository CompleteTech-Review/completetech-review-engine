import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  runCustomWorkflowSmoke,
  type CustomWorkflowSmokeInput,
} from '../src/custom-workflow-smoke.js';
import type { WorkflowCompletionLedger } from '../src/workflow-graph.js';

const baseExampleBytes = readFileSync(
  new URL('../../../docs/examples/workflow-custom-v1.json', import.meta.url),
);

interface RawNode {
  id: string;
  type: string;
  dependsOn: string[];
  config: Record<string, unknown>;
}

interface RawWorkflowDocument {
  schemaVersion: 1;
  key: string;
  version: number;
  nodes: RawNode[];
}

interface RevisionFixture {
  name: 'rev1' | 'rev2';
  tenant: string;
  documentBytes: Uint8Array;
  identity: { key: string; version: number; contentDigest: string };
  approval: { tenant: string; key: string; version: number; contentDigest: string };
  requiredSpecialists: Array<{ agent: string; manifestVersion: string }>;
}

const TENANT = 'tenant-a';
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function buildRevision(
  name: 'rev1' | 'rev2',
  version: number,
  betaDependsOn: string[],
  pins: { alpha: string; beta: string },
): RevisionFixture {
  const doc = JSON.parse(baseExampleBytes.toString('utf8')) as RawWorkflowDocument;
  doc.version = version;
  doc.nodes = doc.nodes.map((node) => {
    if (node.id === 'alpha') {
      return {
        id: 'alpha',
        type: 'specialist_agent',
        dependsOn: ['fork'],
        config: {
          agent: 'alpha',
          manifestVersion: pins.alpha,
          timeoutMs: 30_000,
          maxCostMicrousd: 1_000,
        },
      };
    }
    if (node.id === 'beta') {
      return {
        id: 'beta',
        type: 'specialist_agent',
        dependsOn: betaDependsOn,
        config: {
          agent: 'beta',
          manifestVersion: pins.beta,
          timeoutMs: 30_000,
          maxCostMicrousd: 1_000,
        },
      };
    }
    return node;
  });

  const documentBytes = Buffer.from(JSON.stringify(doc, null, 2));
  const identity = {
    key: doc.key,
    version: doc.version,
    contentDigest: sha256(documentBytes),
  };
  return {
    name,
    tenant: TENANT,
    documentBytes,
    identity,
    approval: { tenant: TENANT, ...identity },
    requiredSpecialists: [
      { agent: 'alpha', manifestVersion: pins.alpha },
      { agent: 'beta', manifestVersion: pins.beta },
    ],
  };
}

const rev1 = buildRevision('rev1', 1, ['fork'], { alpha: '1.2.3', beta: '2.3.4' });
const rev2 = buildRevision('rev2', 2, ['alpha'], { alpha: '1.3.0', beta: '2.4.0' });

function smokeInput(
  revision: RevisionFixture,
  overrides: Partial<Omit<CustomWorkflowSmokeInput<string>, 'fixture' | 'handler'>> = {},
) {
  return {
    tenant: revision.tenant,
    approval: revision.approval,
    identity: revision.identity,
    documentBytes: revision.documentBytes,
    requiredSpecialists: revision.requiredSpecialists,
    ...overrides,
  };
}

interface BranchExpectation {
  revision: RevisionFixture;
  branch: 'clean' | 'alpha-fails' | 'beta-fails';
  failNode?: 'alpha' | 'beta';
  expectedTrace: string[];
  expectedOutcome: 'succeeded' | 'failed';
  expectedCompleted: string[];
  expectedPrevented: string[];
}

const branchExpectations: BranchExpectation[] = [
  {
    revision: rev1,
    branch: 'clean',
    expectedTrace: ['start', 'fork', 'alpha', 'beta', 'join', 'finish'],
    expectedOutcome: 'succeeded',
    expectedCompleted: ['alpha', 'beta', 'finish', 'fork', 'join', 'start'],
    expectedPrevented: [],
  },
  {
    revision: rev1,
    branch: 'alpha-fails',
    failNode: 'alpha',
    expectedTrace: ['start', 'fork', 'alpha', 'beta'],
    expectedOutcome: 'failed',
    expectedCompleted: ['alpha', 'beta', 'fork', 'start'],
    expectedPrevented: ['finish', 'join'],
  },
  {
    revision: rev1,
    branch: 'beta-fails',
    failNode: 'beta',
    expectedTrace: ['start', 'fork', 'alpha', 'beta'],
    expectedOutcome: 'failed',
    expectedCompleted: ['alpha', 'beta', 'fork', 'start'],
    expectedPrevented: ['finish', 'join'],
  },
  {
    revision: rev2,
    branch: 'clean',
    expectedTrace: ['start', 'fork', 'alpha', 'beta', 'join', 'finish'],
    expectedOutcome: 'succeeded',
    expectedCompleted: ['alpha', 'beta', 'finish', 'fork', 'join', 'start'],
    expectedPrevented: [],
  },
  {
    revision: rev2,
    branch: 'alpha-fails',
    failNode: 'alpha',
    expectedTrace: ['start', 'fork', 'alpha'],
    expectedOutcome: 'failed',
    expectedCompleted: ['alpha', 'fork', 'start'],
    expectedPrevented: ['beta', 'finish', 'join'],
  },
  {
    revision: rev2,
    branch: 'beta-fails',
    failNode: 'beta',
    expectedTrace: ['start', 'fork', 'alpha', 'beta'],
    expectedOutcome: 'failed',
    expectedCompleted: ['alpha', 'beta', 'fork', 'start'],
    expectedPrevented: ['finish', 'join'],
  },
];

const succeeded = (nodeId: string) => ({ nodeId, status: 'succeeded' as const });

function makeHandler(failNode?: 'alpha' | 'beta') {
  return vi.fn(async (node: { id: string }) =>
    node.id === failNode ? ('failed' as const) : ('succeeded' as const),
  );
}

function sliceLedger(ledger: WorkflowCompletionLedger, count: number): WorkflowCompletionLedger {
  return {
    key: ledger.key,
    version: ledger.version,
    contentDigest: ledger.contentDigest,
    records: ledger.records.slice(0, count),
  };
}

describe('custom DAG revision cutover', () => {
  it('retains identical node IDs while changing dependencies, manifest pins, and digests', () => {
    const doc1 = JSON.parse(
      Buffer.from(rev1.documentBytes).toString('utf8'),
    ) as RawWorkflowDocument;
    const doc2 = JSON.parse(
      Buffer.from(rev2.documentBytes).toString('utf8'),
    ) as RawWorkflowDocument;

    expect(doc1.key).toBe('fixture-custom');
    expect(doc2.key).toBe('fixture-custom');
    expect(doc1.version).toBe(1);
    expect(doc2.version).toBe(2);
    expect(doc1.nodes.map((node) => node.id)).toEqual([
      'start',
      'fork',
      'alpha',
      'beta',
      'join',
      'finish',
    ]);
    expect(doc2.nodes.map((node) => node.id)).toEqual(doc1.nodes.map((node) => node.id));
    expect(doc1.nodes.find((node) => node.id === 'beta')?.dependsOn).toEqual(['fork']);
    expect(doc2.nodes.find((node) => node.id === 'beta')?.dependsOn).toEqual(['alpha']);
    expect(rev1.identity.contentDigest).not.toBe(rev2.identity.contentDigest);
    expect(rev1.requiredSpecialists).not.toEqual(rev2.requiredSpecialists);
  });

  it.each(branchExpectations)(
    'records trace and terminal results for $revision.name $branch branch',
    async ({
      revision,
      branch,
      failNode,
      expectedTrace,
      expectedOutcome,
      expectedCompleted,
      expectedPrevented,
    }) => {
      const handler = makeHandler(failNode);
      const result = await runCustomWorkflowSmoke({
        ...smokeInput(revision),
        fixture: `${revision.name}-${branch}`,
        handler,
      });

      expect(handler.mock.calls.map(([node]) => node.id)).toEqual(expectedTrace);
      expect(result.outcome).toBe(expectedOutcome);
      expect(result.replay.completed).toEqual(expectedCompleted);
      expect(result.replay.prevented).toEqual(expectedPrevented);
      expect(result.replay.ready).toEqual([]);
      expect(result.replay.waiting).toEqual([]);
      expect(result.ledger.key).toBe(revision.identity.key);
      expect(result.ledger.version).toBe(revision.identity.version);
      expect(result.ledger.contentDigest).toBe(revision.identity.contentDigest);
    },
  );

  it.each(branchExpectations)(
    'resumes captured partial ledgers under the original pin for $revision.name $branch',
    async ({ revision, branch, failNode, expectedTrace, expectedOutcome, expectedPrevented }) => {
      const fullHandler = makeHandler(failNode);
      const uninterrupted = await runCustomWorkflowSmoke({
        ...smokeInput(revision),
        fixture: `${revision.name}-${branch}`,
        handler: fullHandler,
      });

      for (let cut = 1; cut < uninterrupted.ledger.records.length; cut += 1) {
        const partial = sliceLedger(uninterrupted.ledger, cut);
        const originalLength = partial.records.length;
        const resumeHandler = makeHandler(failNode);
        const resumed = await runCustomWorkflowSmoke({
          ...smokeInput(revision, { ledger: partial }),
          fixture: `${revision.name}-${branch}-resume-${cut}`,
          handler: resumeHandler,
        });

        expect(resumeHandler.mock.calls.map(([node]) => node.id)).toEqual(expectedTrace.slice(cut));
        expect(resumed.outcome).toBe(expectedOutcome);
        expect(resumed.replay).toEqual(uninterrupted.replay);
        expect(resumed.replay.prevented).toEqual(expectedPrevented);
        expect(resumed.ledger.records).toEqual(uninterrupted.ledger.records);
        expect(partial.records).toHaveLength(originalLength);
      }
    },
  );

  it('allows a beta-before-alpha partial resume on rev1 where beta is an independent sibling', async () => {
    const partialRev1: WorkflowCompletionLedger = {
      ...rev1.identity,
      records: [succeeded('start'), succeeded('fork'), succeeded('beta')],
    };

    const cleanHandler = makeHandler();
    const cleanResumed = await runCustomWorkflowSmoke({
      ...smokeInput(rev1, { ledger: partialRev1 }),
      fixture: 'rev1-beta-first-clean',
      handler: cleanHandler,
    });
    expect(cleanHandler.mock.calls.map(([node]) => node.id)).toEqual(['alpha', 'join', 'finish']);
    expect(cleanResumed.outcome).toBe('succeeded');
    expect(cleanResumed.replay.prevented).toEqual([]);

    const failHandler = makeHandler('alpha');
    const failResumed = await runCustomWorkflowSmoke({
      ...smokeInput(rev1, { ledger: partialRev1 }),
      fixture: 'rev1-beta-first-alpha-fails',
      handler: failHandler,
    });
    expect(failHandler.mock.calls.map(([node]) => node.id)).toEqual(['alpha']);
    expect(failResumed.outcome).toBe('failed');
    expect(failResumed.replay.prevented).toEqual(['finish', 'join']);
  });

  it('rejects every crossed revision, approval, byte, pin, tenant, and ledger input before handler activity', async () => {
    const rev1Full = await runCustomWorkflowSmoke({
      ...smokeInput(rev1),
      fixture: 'capture-rev1',
      handler: makeHandler(),
    });
    const rev2Full = await runCustomWorkflowSmoke({
      ...smokeInput(rev2),
      fixture: 'capture-rev2',
      handler: makeHandler(),
    });
    const rev1Partial = sliceLedger(rev1Full.ledger, 3); // start, fork, alpha
    const rev2Partial = sliceLedger(rev2Full.ledger, 3); // start, fork, alpha

    const rev1Failed = await runCustomWorkflowSmoke({
      ...smokeInput(rev1),
      fixture: 'capture-rev1-failed',
      handler: makeHandler('alpha'),
    });
    const rev2Failed = await runCustomWorkflowSmoke({
      ...smokeInput(rev2),
      fixture: 'capture-rev2-failed',
      handler: makeHandler('alpha'),
    });

    const cases: Array<{
      label: string;
      input: Omit<CustomWorkflowSmokeInput<string>, 'fixture' | 'handler'>;
      error: string | RegExp;
    }> = [
      {
        label: 'rev1 identity/bytes with rev2 approval',
        input: smokeInput(rev1, { approval: rev2.approval }),
        error: 'Approval scope does not match requested tenant and document identity',
      },
      {
        label: 'rev2 identity/bytes with rev1 approval',
        input: smokeInput(rev2, { approval: rev1.approval }),
        error: 'Approval scope does not match requested tenant and document identity',
      },
      {
        label: 'rev1 approval/identity with rev2 bytes',
        input: smokeInput(rev1, { documentBytes: rev2.documentBytes }),
        error: 'Workflow content digest mismatch',
      },
      {
        label: 'rev2 approval/identity with rev1 bytes',
        input: smokeInput(rev2, { documentBytes: rev1.documentBytes }),
        error: 'Workflow content digest mismatch',
      },
      {
        label: 'rev1 identity with rev2 approval/bytes/pins',
        input: smokeInput(rev2, { identity: rev1.identity }),
        error: 'Approval scope does not match requested tenant and document identity',
      },
      {
        label: 'rev2 identity with rev1 approval/bytes/pins',
        input: smokeInput(rev1, { identity: rev2.identity }),
        error: 'Approval scope does not match requested tenant and document identity',
      },
      {
        label: 'rev1 graph with rev2 required specialist pins',
        input: smokeInput(rev1, { requiredSpecialists: rev2.requiredSpecialists }),
        error: 'Required specialist pin is missing or conflicting: alpha',
      },
      {
        label: 'rev2 graph with rev1 required specialist pins',
        input: smokeInput(rev2, { requiredSpecialists: rev1.requiredSpecialists }),
        error: 'Required specialist pin is missing or conflicting: alpha',
      },
      {
        label: 'rev1 graph with rev2 clean partial ledger',
        input: smokeInput(rev1, { ledger: rev2Partial }),
        error: 'Workflow pin does not match completion ledger',
      },
      {
        label: 'rev2 graph with rev1 clean partial ledger',
        input: smokeInput(rev2, { ledger: rev1Partial }),
        error: 'Workflow pin does not match completion ledger',
      },
      {
        label: 'rev1 graph with rev2 failed ledger',
        input: smokeInput(rev1, { ledger: rev2Failed.ledger }),
        error: 'Workflow pin does not match completion ledger',
      },
      {
        label: 'rev2 graph with rev1 failed ledger',
        input: smokeInput(rev2, { ledger: rev1Failed.ledger }),
        error: 'Workflow pin does not match completion ledger',
      },
      {
        label: 'cross-tenant request with rev1 approval',
        input: smokeInput(rev1, { tenant: 'tenant-b' }),
        error: 'Approval scope does not match requested tenant and document identity',
      },
    ];

    const handler = makeHandler();
    for (const testCase of cases) {
      await expect(
        runCustomWorkflowSmoke({
          ...testCase.input,
          fixture: testCase.label,
          handler,
        }),
        testCase.label,
      ).rejects.toThrow(testCase.error);
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects same-version byte changes and cross-ledger reuse before handler activity', async () => {
    const fullRev1 = await runCustomWorkflowSmoke({
      ...smokeInput(rev1),
      fixture: 'capture-rev1-same-version',
      handler: makeHandler(),
    });
    const rev1Partial = sliceLedger(fullRev1.ledger, 3);

    // Same version, identical parsed DAG, trailing newline changes the SHA-256 digest.
    const sameVersionAlteredRev1 = Buffer.from(
      `${Buffer.from(rev1.documentBytes).toString('utf8')}\n`,
    );
    const alteredDigestRev1 = sha256(sameVersionAlteredRev1);
    expect(alteredDigestRev1).not.toBe(rev1.identity.contentDigest);

    // Same version, minified JSON changes bytes and digest without changing schema version or graph.
    const sameVersionAlteredRev2 = Buffer.from(
      JSON.stringify(JSON.parse(Buffer.from(rev2.documentBytes).toString('utf8'))),
    );
    const alteredDigestRev2 = sha256(sameVersionAlteredRev2);
    expect(alteredDigestRev2).not.toBe(rev2.identity.contentDigest);

    const handler = makeHandler();

    await expect(
      runCustomWorkflowSmoke({
        ...smokeInput(rev1, { documentBytes: sameVersionAlteredRev1 }),
        fixture: 'rev1-same-version-byte-change',
        handler,
      }),
    ).rejects.toThrow('Workflow content digest mismatch');

    await expect(
      runCustomWorkflowSmoke({
        ...smokeInput(rev2, { documentBytes: sameVersionAlteredRev2 }),
        fixture: 'rev2-same-version-byte-change',
        handler,
      }),
    ).rejects.toThrow('Workflow content digest mismatch');

    // Even when the altered same-version bytes are re-pinned and re-approved, the prior ledger is rejected.
    const repinnedIdentity = { ...rev1.identity, contentDigest: alteredDigestRev1 };
    await expect(
      runCustomWorkflowSmoke({
        ...smokeInput(rev1, {
          documentBytes: sameVersionAlteredRev1,
          identity: repinnedIdentity,
          approval: { tenant: TENANT, ...repinnedIdentity },
          ledger: rev1Partial,
        }),
        fixture: 'rev1-repinned-same-version-old-ledger',
        handler,
      }),
    ).rejects.toThrow('Workflow pin does not match completion ledger');

    expect(handler).not.toHaveBeenCalled();
  });

  it('rejects rev1 sibling-only ledger order even if re-pinned to rev2 before handler activity', async () => {
    const repinnedToRev2: WorkflowCompletionLedger = {
      ...rev2.identity,
      records: [succeeded('start'), succeeded('fork'), succeeded('beta')],
    };

    const handler = makeHandler();
    await expect(
      runCustomWorkflowSmoke({
        ...smokeInput(rev2, { ledger: repinnedToRev2 }),
        fixture: 'rev2-with-rev1-beta-only-cut',
        handler,
      }),
    ).rejects.toThrow('Completion requires successful predecessors');
    expect(handler).not.toHaveBeenCalled();
  });
});
