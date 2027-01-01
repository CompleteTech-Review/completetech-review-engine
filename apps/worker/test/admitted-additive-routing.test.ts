import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CHANGED_AREAS } from '@ctr/core';
import type { AdmittedCaptureReader, TenantDatabase } from '@ctr/db';

const ports = vi.hoisted(() => ({ read: vi.fn(), record: vi.fn(), attributes: vi.fn() }));
vi.mock('@ctr/db', () => ({
  openFileAnalysisStore: () => ({ read: ports.read, record: ports.record }),
}));
vi.mock('@ctr/github-app/base-review-file-attributes', () => ({
  captureBaseReviewFileAttributes: ports.attributes,
}));
import { createAdmittedFileAnalysis } from '../src/admitted-file-analysis.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const id = '11111111-1111-1111-1111-111111111111';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const key = { tenantId: id, runId: id, expectedHeadSha: head };
const policy = {
  baseSha: base,
  policyDigest: 'c'.repeat(64),
  mandatoryAgents: ['required'],
  floorAgents: ['floor'],
  sensitivity: 'ordinary',
  rubric: {
    method: 'weighted-sum-v1' as const,
    version: 'v1',
    areaWeights: CHANGED_AREAS.map((area) => ({ area, weight: 1 })),
    perChangedLine: 1,
    sensitivityWeights: [{ key: 'ordinary', weight: 0 }],
  },
};
function setup() {
  const binding = {
    tenantId: id,
    runId: id,
    snapshotId: id,
    repositoryId: id,
    pullNumber: 1,
    headSha: head,
    app: 'review' as const,
    installationId: id,
    githubAppId: 2,
    githubInstallationId: 3,
    githubRepositoryId: 4,
    owner: 'owner',
    repo: 'repo',
  };
  const files = [
    {
      filename: 'generated.js',
      previousFilename: 'yarn.lock',
      status: 'renamed',
      sha: head,
      additions: 2,
      deletions: 3,
      changes: 5,
      content: null,
    },
  ];
  const document = JSON.stringify({
    schemaVersion: 1,
    app: 'review',
    installationId: 3,
    repositoryId: 4,
    owner: 'owner',
    repo: 'repo',
    pullNumber: 1,
    headSha: head,
    baseSha: base,
    mergeBaseSha: base,
    files,
    diff: '',
  });
  const capture = {
    tenantId: id,
    runId: id,
    snapshotId: id,
    repositoryId: id,
    pullNumber: 1,
    headSha: head,
    app: 'review',
    installationId: id,
    githubAppId: 2,
    document,
    contentHash: hash(document),
  };
  const output =
    ['generated.js', 'yarn.lock']
      .flatMap((path) => [
        path,
        'linguist-generated',
        path === 'generated.js' ? 'set' : 'unspecified',
        path,
        'linguist-vendored',
        'unspecified',
      ])
      .join('\0') + '\0';
  const receipt = {
    version: 'ctr-base-review-attributes-v1',
    selectionVersion: 'ctr-review-files-v1',
    gitVersion: 'git version 2',
    repositoryId: 4,
    snapshotContentHash: capture.contentHash,
    baseSha: base,
    attributeBaseSha: base,
    headSha: head,
    files: [{ path: 'generated.js', previousPath: 'yarn.lock' }],
    attributeOutput: output,
  };
  const admitted = { binding, capture };
  const attributes = { ...receipt, contentHash: hash(JSON.stringify(receipt)) };
  const reader = { read: vi.fn().mockResolvedValue(admitted), close: vi.fn() };
  ports.attributes.mockResolvedValue(attributes);
  ports.read.mockResolvedValue(null);
  ports.record.mockImplementation(async (_key, record) => record);
  return {
    admitted,
    reader,
    loader: createAdmittedFileAnalysis(
      {} as TenantDatabase,
      reader as unknown as AdmittedCaptureReader,
      '/tmp',
    ),
  };
}
const facts = () => ({
  context: { risk: 'low' as const },
  conditions: { 'required-for-generated': { paths: ['generated.js'] } },
});

beforeEach(() => vi.resetAllMocks());
describe('admitted additive routing', () => {
  it('retains every original floor agent for eligible and ineligible proposals', async () => {
    const { loader } = setup();
    const original = await loader.route(key, policy, facts());
    const routed = await loader.routeAdditive(key, policy, facts(), {
      floorDepth: 2,
      eligibleAgentKeys: ['extra'],
      proposal: {
        additionalAgents: ['extra', 'ineligible'],
        depth: 4,
        justification: 'review generated output',
      },
    });
    expect(routed.analysis).toEqual(original.analysis);
    expect(routed.mandatoryAgents).toEqual(original.floor.mandatoryAgents);
    expect(routed.selectedAgents).toEqual([...original.floor.mandatoryAgents, 'extra'].sort());
    expect(routed.depth).toBe(4);
    expect(routed.justification).toBe('review generated output');
    expect(original.analysis.selection.routingPaths).toEqual(['generated.js', 'yarn.lock']);
    expect(original.analysis.selection.optionalPaths).not.toContain('generated.js');
    expect(routed.selectedAgents).toContain('supply-shield');
    expect(routed.selectedAgents).toContain('required-for-generated');
  });
  it('keeps the floor and minimum depth for absent or malformed proposals', async () => {
    const { loader } = setup();
    const original = await loader.route(key, policy, facts());
    for (const proposal of [
      undefined,
      { additionalAgents: ['extra'], depth: -1 },
      { additionalAgents: ['extra'], justification: ' ' },
    ]) {
      const routed = await loader.routeAdditive(key, policy, facts(), {
        floorDepth: 3,
        eligibleAgentKeys: ['extra'],
        proposal,
      });
      expect(routed.mandatoryAgents).toEqual(original.floor.mandatoryAgents);
      expect(routed.selectedAgents).toEqual(original.floor.mandatoryAgents);
      expect(routed.depth).toBe(3);
      expect(routed.justification).toBeNull();
    }
  });
  it('snapshots mutable proposal and eligibility before acquisition', async () => {
    const { loader, reader, admitted } = setup();
    const routingFacts = facts();
    const options = {
      floorDepth: 2,
      eligibleAgentKeys: ['allowed'],
      proposal: { additionalAgents: ['allowed'], depth: 3, justification: 'captured proposal' },
    };
    let resume!: () => void;
    reader.read.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        resume = resolve;
      });
      return admitted;
    });
    const pending = loader.routeAdditive(key, policy, routingFacts, options);
    await Promise.resolve();
    options.floorDepth = 0;
    options.eligibleAgentKeys.splice(0, 1, 'other');
    options.proposal.additionalAgents.splice(0, 1, 'other');
    options.proposal.justification = 'mutated';
    resume();
    const result = await pending;
    expect(result.selectedAgents).toContain('allowed');
    expect(result.selectedAgents).not.toContain('other');
    expect(result.depth).toBe(3);
    expect(result.justification).toBe('captured proposal');
  });
  it('preserves restricted bot floors and rejects mismatched bot scope', async () => {
    const { loader } = setup();
    const botFacts = {
      ...facts(),
      dependencyBot: {
        author: { host: 'github.com', type: 'Bot', id: '49699333', login: 'dependabot[bot]' },
        scope: { repositoryId: '4', pullNumber: 1, headSha: head },
      },
    };
    const original = await loader.route(key, policy, botFacts);
    const routed = await loader.routeAdditive(key, policy, botFacts, {
      floorDepth: 2,
      eligibleAgentKeys: ['extra'],
      proposal: { additionalAgents: ['extra'], depth: 5, justification: 'proposal' },
    });
    expect(routed.mandatoryAgents).toEqual(original.floor.mandatoryAgents);
    expect(routed.selectedAgents).toEqual(original.floor.mandatoryAgents);
    expect(routed.depth).toBe(2);
    expect(routed.selectedAgents).toEqual(
      expect.arrayContaining(['supply-shield', 'release-guard']),
    );
    await expect(
      loader.routeAdditive(
        key,
        policy,
        {
          ...botFacts,
          dependencyBot: {
            ...botFacts.dependencyBot,
            scope: { ...botFacts.dependencyBot.scope, pullNumber: 2 },
          },
        },
        { floorDepth: 2, eligibleAgentKeys: [], proposal: undefined },
      ),
    ).rejects.toThrow('Invalid admitted');
  });
  it('stops on cancellation during capture', async () => {
    const { loader } = setup();
    const controller = new AbortController();
    ports.attributes.mockImplementationOnce(async () => {
      controller.abort();
      return setup().admitted;
    });
    await expect(
      loader.routeAdditive(
        key,
        policy,
        facts(),
        { floorDepth: 1, eligibleAgentKeys: [], proposal: undefined },
        controller.signal,
      ),
    ).rejects.toThrow();
    expect(ports.record).not.toHaveBeenCalled();
  });
});
