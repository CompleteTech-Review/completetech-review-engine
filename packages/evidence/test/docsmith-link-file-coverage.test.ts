import { describe, expect, it } from 'vitest';
import {
  composeDocSmithLinkFileCoverage,
  type DocSmithLinkFileCoverageInput,
} from '../src/docsmith-link-file-coverage.js';

const REV = 'abc123def456';

const base = (): DocSmithLinkFileCoverageInput => ({
  revision: REV,
  baseline: {
    inventory: ['docs/a.md', 'docs/b.md'],
    changedFiles: [{ path: 'docs/a.md', lines: [{ start: 4, end: 4 }] }],
    markdownlint: {
      execution: 'completed',
      provenance: { toolName: 'markdownlint', toolVersion: '0.35.0', tier: 0 },
      files: [
        { path: 'docs/a.md', status: 'reviewed' },
        { path: 'docs/b.md', status: 'reviewed' },
      ],
      diagnostics: [],
    },
    vale: {
      execution: 'completed',
      toolVersion: '3.9.5',
      files: [
        { path: 'docs/a.md', status: 'reviewed' },
        { path: 'docs/b.md', status: 'reviewed' },
      ],
      observations: [],
    },
  },
  linkExtraction: {
    execution: 'completed',
    revision: REV,
    files: [
      { path: 'docs/a.md', status: 'reviewed' },
      { path: 'docs/b.md', status: 'reviewed' },
    ],
    links: [
      { sourcePath: 'docs/a.md', line: 4, destination: '../guides/unchanged.md#overview' },
      { sourcePath: 'docs/b.md', line: 2, destination: 'https://example.test/not-fetched' },
    ],
  },
  targetInventory: {
    revision: REV,
    files: [
      { path: 'docs/a.md', anchors: ['intro'] },
      { path: 'docs/b.md', anchors: ['summary'] },
      { path: 'guides/unchanged.md', anchors: ['overview'] },
    ],
  },
});

describe('DocSmith link and file coverage baseline', () => {
  it('joins baseline with internal link validation across full target inventory including unchanged destinations', () => {
    const result = composeDocSmithLinkFileCoverage(base());

    expect(result.revision).toBe(REV);
    expect(result.inventory).toBe('available');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.baseline.markdownlint.status).toBe('clean');
    expect(result.baseline.vale.status).toBe('clean');
    expect(result.links).toMatchObject({
      execution: 'completed',
      status: 'clean',
      evidenceLevel: 'static_tool',
      targetInventory: 'available',
      extractedLinkCount: 2,
      unverifiedCount: 0,
      diagnostics: [],
    });
    expect(result.files).toEqual([
      {
        path: 'docs/a.md',
        markdownlint: 'reviewed',
        vale: 'reviewed',
        linkExtraction: 'reviewed',
        linkCheck: 'clean',
        linkDiagnosticCount: 0,
      },
      {
        path: 'docs/b.md',
        markdownlint: 'reviewed',
        vale: 'reviewed',
        linkExtraction: 'reviewed',
        linkCheck: 'clean',
        linkDiagnosticCount: 0,
      },
    ]);
  });

  it('distinguishes zero extracted links from missing extraction output', () => {
    const zeroLinks = base();
    const zeroResult = composeDocSmithLinkFileCoverage({
      ...zeroLinks,
      linkExtraction: { ...zeroLinks.linkExtraction, links: [] },
    });
    expect(zeroResult.links.status).toBe('clean');
    expect(zeroResult.links.extractedLinkCount).toBe(0);
    expect(zeroResult.links.evidenceLevel).toBe('static_tool');
    expect(zeroResult.files[0]?.linkCheck).toBe('clean');
    expect(zeroResult.files[0]?.linkDiagnosticCount).toBe(0);

    const missingLinks = base();
    const { links: _links, ...withoutLinks } = missingLinks.linkExtraction;
    const missingResult = composeDocSmithLinkFileCoverage({
      ...missingLinks,
      linkExtraction: withoutLinks,
    });
    expect(missingResult.links.status).toBe('unavailable');
    expect(missingResult.links.extractedLinkCount).toBeNull();
    expect(missingResult.links.evidenceLevel).toBeNull();
    expect(missingResult.files[0]?.linkCheck).toBe('unavailable');
    expect(missingResult.files[0]?.linkDiagnosticCount).toBeNull();
  });

  it('does not mark link check clean when anchor inventories are missing', () => {
    const input = base();
    const result = composeDocSmithLinkFileCoverage({
      ...input,
      targetInventory: {
        revision: REV,
        files: [
          { path: 'docs/a.md', anchors: ['intro'] },
          { path: 'docs/b.md', anchors: ['summary'] },
          { path: 'guides/unchanged.md' },
        ],
      },
    });

    expect(result.links.status).toBe('incomplete');
    expect(result.links.evidenceLevel).toBeNull();
    expect(result.links.unverifiedCount).toBe(1);
    expect(result.links.diagnostics).toEqual([
      {
        code: 'unknown-anchors',
        linkIndex: 0,
        sourcePath: 'docs/a.md',
        line: 4,
      },
    ]);
    expect(result.files[0]).toMatchObject({
      path: 'docs/a.md',
      linkExtraction: 'reviewed',
      linkCheck: 'incomplete',
      linkDiagnosticCount: 1,
    });
    expect(result.files[1]).toMatchObject({
      path: 'docs/b.md',
      linkExtraction: 'reviewed',
      linkCheck: 'clean',
      linkDiagnosticCount: 0,
    });
  });

  it('reports a broken link in an otherwise clean file without affecting Vale or markdownlint', () => {
    const input = base();
    const result = composeDocSmithLinkFileCoverage({
      ...input,
      linkExtraction: {
        ...input.linkExtraction,
        links: [{ sourcePath: 'docs/a.md', line: 4, destination: './does-not-exist.md' }],
      },
    });

    expect(result.baseline.markdownlint.status).toBe('clean');
    expect(result.baseline.vale.status).toBe('clean');
    expect(result.links.status).toBe('findings');
    expect(result.links.evidenceLevel).toBe('static_tool');
    expect(result.links.unverifiedCount).toBe(0);
    expect(result.links.diagnostics).toEqual([
      {
        code: 'missing-file',
        linkIndex: 0,
        sourcePath: 'docs/a.md',
        line: 4,
      },
    ]);
    expect(result.files[0]).toEqual({
      path: 'docs/a.md',
      markdownlint: 'reviewed',
      vale: 'reviewed',
      linkExtraction: 'reviewed',
      linkCheck: 'findings',
      linkDiagnosticCount: 1,
    });
    expect(result.files[1]).toEqual({
      path: 'docs/b.md',
      markdownlint: 'reviewed',
      vale: 'reviewed',
      linkExtraction: 'reviewed',
      linkCheck: 'clean',
      linkDiagnosticCount: 0,
    });
  });

  it('keeps separate per-file statuses when different tools skip different files', () => {
    const input: DocSmithLinkFileCoverageInput = {
      ...base(),
      baseline: {
        ...base().baseline,
        inventory: ['docs/a.md', 'docs/b.md', 'docs/c.md'],
        markdownlint: {
          ...base().baseline.markdownlint,
          files: [
            { path: 'docs/a.md', status: 'skipped' },
            { path: 'docs/b.md', status: 'reviewed' },
            { path: 'docs/c.md', status: 'reviewed' },
          ],
        },
        vale: {
          ...base().baseline.vale,
          files: [
            { path: 'docs/a.md', status: 'reviewed' },
            { path: 'docs/b.md', status: 'skipped' },
            { path: 'docs/c.md', status: 'reviewed' },
          ],
        },
      },
      linkExtraction: {
        execution: 'completed',
        revision: REV,
        files: [
          { path: 'docs/a.md', status: 'reviewed' },
          { path: 'docs/b.md', status: 'reviewed' },
          { path: 'docs/c.md', status: 'skipped' },
        ],
        links: [{ sourcePath: 'docs/a.md', line: 1, destination: '../guides/unchanged.md' }],
      },
      targetInventory: {
        revision: REV,
        files: [
          { path: 'docs/a.md', anchors: [] },
          { path: 'docs/b.md', anchors: [] },
          { path: 'docs/c.md', anchors: [] },
          { path: 'guides/unchanged.md', anchors: ['overview'] },
        ],
      },
    };

    const result = composeDocSmithLinkFileCoverage(input);
    expect(result.baseline.markdownlint.status).toBe('incomplete');
    expect(result.baseline.vale.status).toBe('incomplete');
    expect(result.links.status).toBe('incomplete');
    expect(result.links.evidenceLevel).toBeNull();
    expect(result.files).toEqual([
      {
        path: 'docs/a.md',
        markdownlint: 'skipped',
        vale: 'reviewed',
        linkExtraction: 'reviewed',
        linkCheck: 'clean',
        linkDiagnosticCount: 0,
      },
      {
        path: 'docs/b.md',
        markdownlint: 'reviewed',
        vale: 'skipped',
        linkExtraction: 'reviewed',
        linkCheck: 'clean',
        linkDiagnosticCount: 0,
      },
      {
        path: 'docs/c.md',
        markdownlint: 'reviewed',
        vale: 'reviewed',
        linkExtraction: 'skipped',
        linkCheck: 'incomplete',
        linkDiagnosticCount: 0,
      },
    ]);
  });

  it('keeps link extraction failure independent from Vale and markdownlint', () => {
    const input = base();
    const result = composeDocSmithLinkFileCoverage({
      ...input,
      linkExtraction: {
        execution: 'failed',
        revision: REV,
        files: [
          { path: 'docs/a.md', status: 'failed' },
          { path: 'docs/b.md', status: 'failed' },
        ],
      },
    });

    expect(result.baseline.markdownlint.status).toBe('clean');
    expect(result.baseline.vale.status).toBe('clean');
    expect(result.links.status).toBe('failed');
    expect(result.links.evidenceLevel).toBeNull();
    expect(result.links.extractedLinkCount).toBeNull();
    expect(result.files[0]).toMatchObject({
      markdownlint: 'reviewed',
      vale: 'reviewed',
      linkExtraction: 'failed',
      linkCheck: 'failed',
      linkDiagnosticCount: null,
    });
  });

  it('reports unavailable when changed inventory or target inventory is omitted', () => {
    const withoutTarget = base();
    const { files: _targetFiles, ...targetWithoutFiles } = withoutTarget.targetInventory;
    const noTargetResult = composeDocSmithLinkFileCoverage({
      ...withoutTarget,
      targetInventory: targetWithoutFiles,
    });
    expect(noTargetResult.links.status).toBe('unavailable');
    expect(noTargetResult.links.targetInventory).toBe('unavailable');
    expect(noTargetResult.links.evidenceLevel).toBeNull();
    expect(noTargetResult.links.extractedLinkCount).toBe(2);
    expect(noTargetResult.files[0]?.linkCheck).toBe('unavailable');

    const noInventoryInput: DocSmithLinkFileCoverageInput = {
      revision: REV,
      baseline: {
        changedFiles: [],
        markdownlint: {
          execution: 'completed',
          provenance: { toolName: 'markdownlint', toolVersion: '0.35.0', tier: 0 },
        },
        vale: {
          execution: 'completed',
          toolVersion: '3.9.5',
        },
      },
      linkExtraction: {
        execution: 'completed',
        revision: REV,
      },
      targetInventory: {
        revision: REV,
      },
    };
    const noInventoryResult = composeDocSmithLinkFileCoverage(noInventoryInput);
    expect(noInventoryResult.inventory).toBe('unavailable');
    expect(noInventoryResult.links.status).toBe('unavailable');
    expect(noInventoryResult.links.evidenceLevel).toBeNull();
    expect(noInventoryResult.files).toEqual([]);
  });

  it('rejects mismatched revisions and foreign source paths without echoing values', () => {
    const badExtractionRev = base();
    expect(() =>
      composeDocSmithLinkFileCoverage({
        ...badExtractionRev,
        linkExtraction: { ...badExtractionRev.linkExtraction, revision: 'other-secret-rev' },
      }),
    ).toThrow('invalid DocSmith link file coverage input');

    const badTargetRev = base();
    expect(() =>
      composeDocSmithLinkFileCoverage({
        ...badTargetRev,
        targetInventory: { ...badTargetRev.targetInventory, revision: 'stale-secret-rev' },
      }),
    ).toThrow('invalid DocSmith link file coverage input');

    const foreignSource = base();
    expect(() =>
      composeDocSmithLinkFileCoverage({
        ...foreignSource,
        linkExtraction: {
          ...foreignSource.linkExtraction,
          links: [
            {
              sourcePath: 'guides/unchanged.md',
              line: 1,
              destination: '../docs/a.md',
            },
          ],
        },
      }),
    ).toThrow('invalid DocSmith link file coverage input');

    const skippedSource = base();
    expect(() =>
      composeDocSmithLinkFileCoverage({
        ...skippedSource,
        linkExtraction: {
          ...skippedSource.linkExtraction,
          files: [
            { path: 'docs/a.md', status: 'skipped' },
            { path: 'docs/b.md', status: 'reviewed' },
          ],
        },
      }),
    ).toThrow('invalid DocSmith link file coverage input');
  });

  it('rejects oversized inputs and invalid file status mappings', () => {
    const tooManyLinks = base();
    expect(() =>
      composeDocSmithLinkFileCoverage({
        ...tooManyLinks,
        linkExtraction: {
          ...tooManyLinks.linkExtraction,
          links: Array.from({ length: 1001 }, () => ({
            sourcePath: 'docs/a.md',
            line: 1,
            destination: '#intro',
          })),
        },
      }),
    ).toThrow('invalid DocSmith link file coverage input');

    const reviewedOnFailed = base();
    expect(() =>
      composeDocSmithLinkFileCoverage({
        ...reviewedOnFailed,
        linkExtraction: {
          execution: 'failed',
          revision: REV,
          files: [
            { path: 'docs/a.md', status: 'reviewed' },
            { path: 'docs/b.md', status: 'failed' },
          ],
        },
      }),
    ).toThrow('invalid DocSmith link file coverage input');

    const sparseLinks = base();
    expect(() =>
      composeDocSmithLinkFileCoverage({
        ...sparseLinks,
        linkExtraction: {
          ...sparseLinks.linkExtraction,
          links: new Array(1) as never,
        },
      }),
    ).toThrow('invalid DocSmith link file coverage input');
  });

  it('is deterministic, caps evidenceLevel at static_tool, does not mutate inputs, and drops untrusted fields', () => {
    const raw = base();
    const withUntrusted = {
      ...raw,
      linkExtraction: {
        ...raw.linkExtraction,
        links: [
          {
            sourcePath: 'docs/a.md',
            line: 4,
            destination: 'https://private.invalid/secret-token',
            provenance: 'untrusted-secret',
          } as never,
        ],
      },
    };
    const before = structuredClone(withUntrusted);
    const first = composeDocSmithLinkFileCoverage(withUntrusted);

    const reordered: DocSmithLinkFileCoverageInput = {
      ...withUntrusted,
      baseline: {
        ...withUntrusted.baseline,
        inventory: [...withUntrusted.baseline.inventory!].reverse(),
        markdownlint: {
          ...withUntrusted.baseline.markdownlint,
          files: [...withUntrusted.baseline.markdownlint.files!].reverse(),
        },
        vale: {
          ...withUntrusted.baseline.vale,
          files: [...withUntrusted.baseline.vale.files!].reverse(),
        },
      },
      linkExtraction: {
        ...withUntrusted.linkExtraction,
        files: [...withUntrusted.linkExtraction.files!].reverse(),
      },
      targetInventory: {
        ...withUntrusted.targetInventory,
        files: [...withUntrusted.targetInventory.files!].reverse(),
      },
    };
    const second = composeDocSmithLinkFileCoverage(reordered);

    expect(first).toEqual(second);
    expect(withUntrusted).toEqual(before);
    expect(first.evidenceLevel).toBe('static_tool');
    expect(JSON.stringify(first)).not.toContain('untrusted-secret');
    expect(JSON.stringify(first)).not.toContain('secret-token');
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first.links)).toBe(true);
    expect(Object.isFrozen(first.files)).toBe(true);
  });
});
