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
function fixture() {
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
  return {
    admitted: { binding, capture },
    attributes: { ...receipt, contentHash: hash(JSON.stringify(receipt)) },
  };
}
function setup() {
  const f = fixture();
  const reader = { read: vi.fn().mockResolvedValue(f.admitted), close: vi.fn() };
  ports.attributes.mockResolvedValue(f.attributes);
  ports.read.mockResolvedValue(null);
  ports.record.mockImplementation(async (_key, record) => record);
  return {
    ...f,
    reader,
    loader: createAdmittedFileAnalysis(
      {} as TenantDatabase,
      reader as unknown as AdmittedCaptureReader,
      '/tmp',
    ),
  };
}
beforeEach(() => vi.resetAllMocks());
describe('admitted file analysis', () => {
  it('preserves the floor under bot restrictions and rejects another pull request', async () => {
    const { loader } = setup();
    const facts = {
      context: { risk: 'low' as const },
      conditions: { 'required-for-generated': { paths: ['generated.js'] } },
      dependencyBot: {
        author: { host: 'github.com', type: 'Bot', id: '49699333', login: 'dependabot[bot]' },
        scope: { repositoryId: '4', pullNumber: 1, headSha: head },
      },
    };
    const plan = await loader.route(key, policy, facts);
    expect(plan.floor.mandatoryAgents).toEqual(
      expect.arrayContaining([
        'required-for-generated',
        'floor',
        'required',
        'supply-shield',
        'release-guard',
      ]),
    );
    facts.dependencyBot.scope.pullNumber = 2;
    await expect(loader.route(key, policy, facts)).rejects.toThrow('Invalid admitted');
  });
  it('rejects array-shaped identity and inconsistent totals before Git access', async () => {
    const { loader, reader, admitted } = setup();
    await expect(
      loader.load({ ...key, runId: [id] as unknown as string }, policy),
    ).rejects.toThrow();
    expect(reader.read).not.toHaveBeenCalled();
    const doc = JSON.parse(admitted.capture.document);
    doc.files[0].changes++;
    const document = JSON.stringify(doc);
    reader.read.mockResolvedValueOnce({
      ...admitted,
      capture: { ...admitted.capture, document, contentHash: hash(document) },
    });
    await expect(loader.load(key, policy)).rejects.toThrow();
    expect(ports.attributes).not.toHaveBeenCalled();
  });
  it('retains both names and required floors and verifies replay', async () => {
    const { loader, reader } = setup();
    const result = await loader.load(key, policy);
    expect(result.selection.routingPaths).toEqual(['generated.js', 'yarn.lock']);
    expect(result.selection.requiredAgents).toEqual(['floor', 'required', 'supply-shield']);
    expect(result.selection.optionalPaths).not.toContain('generated.js');
    expect(result.risk.inputs.changedLines).toBe(5);
    expect(reader.read).toHaveBeenCalledTimes(2);
    const firstKey = ports.record.mock.calls[0]![0];
    ports.read.mockResolvedValue(result);
    await expect(loader.load(key, policy)).resolves.toEqual(result);
    expect(ports.read.mock.calls[1]![0]).toEqual(firstKey);
    expect(ports.record).toHaveBeenCalledTimes(1);
  });
  it('rejects mismatched policy, capture hash, receipt, and stored result', async () => {
    const { loader, reader, admitted, attributes } = setup();
    await expect(loader.load(key, { ...policy, baseSha: head })).rejects.toThrow();
    reader.read.mockResolvedValueOnce({
      ...admitted,
      capture: { ...admitted.capture, contentHash: 'd'.repeat(64) },
    });
    await expect(loader.load(key, policy)).rejects.toThrow();
    ports.attributes.mockResolvedValueOnce({ ...attributes, contentHash: 'd'.repeat(64) });
    await expect(loader.load(key, policy)).rejects.toThrow();
    ports.read.mockResolvedValueOnce({ baseSha: head });
    await expect(loader.load(key, policy)).rejects.toThrow();
    expect(ports.record).not.toHaveBeenCalled();
  });
  it('rejects revoked or changed admission after acquisition', async () => {
    const { loader, reader, admitted } = setup();
    reader.read.mockResolvedValueOnce(admitted).mockRejectedValueOnce(new Error('revoked'));
    await expect(loader.load(key, policy)).rejects.toThrow();
    expect(ports.read).not.toHaveBeenCalled();
  });
  it('rejects a cross-binding capture and overflowing line totals before acquisition', async () => {
    const { loader, reader, admitted } = setup();
    reader.read.mockResolvedValueOnce({
      ...admitted,
      binding: { ...admitted.binding, repositoryId: '22222222-2222-2222-2222-222222222222' },
    });
    await expect(loader.load(key, policy)).rejects.toThrow();
    const doc = JSON.parse(admitted.capture.document);
    doc.files[0].additions = Number.MAX_SAFE_INTEGER;
    const document = JSON.stringify(doc);
    reader.read.mockResolvedValueOnce({
      ...admitted,
      capture: { ...admitted.capture, document, contentHash: hash(document) },
    });
    await expect(loader.load(key, policy)).rejects.toThrow();
    expect(ports.attributes).not.toHaveBeenCalled();
  });
  it('rejects a differing returned record and binds policy changes into the key', async () => {
    const { loader } = setup();
    await loader.load(key, policy);
    const first = ports.record.mock.calls[0]![0];
    await loader.load(key, { ...policy, mandatoryAgents: ['different'] });
    expect(ports.record.mock.calls[1]![0].inputDigest).not.toEqual(first.inputDigest);
    ports.record.mockResolvedValueOnce({ baseSha: head });
    await expect(loader.load(key, policy)).rejects.toThrow();
  });
  it('halts after cancellation or acquisition failure', async () => {
    const { loader, reader } = setup();
    const controller = new AbortController();
    ports.attributes.mockImplementationOnce(async () => {
      controller.abort();
      return fixture().attributes;
    });
    await expect(loader.load(key, policy, controller.signal)).rejects.toThrow();
    expect(reader.read).toHaveBeenCalledTimes(1);
    expect(ports.read).not.toHaveBeenCalled();
    ports.attributes.mockRejectedValueOnce(new Error('failed'));
    await expect(loader.load(key, policy)).rejects.toThrow();
    expect(ports.record).not.toHaveBeenCalled();
  });
});
