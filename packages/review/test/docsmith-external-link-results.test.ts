import { describe, expect, it } from 'vitest';
import { evaluateDocSmithExternalLinkResults } from '../src/docsmith-external-link-results.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-opaque',
  evidenceLevel: 'static_tool' as const,
  source: { path: 'docs/guide.md', line: 14 },
  destinationId: 'destination-opaque',
};
const check = {
  ...scope,
  findingId: 'finding-opaque',
  source: 'static_tool' as const,
  sourcePath: 'docs/guide.md',
  sourceLine: 14,
  destinationId: 'destination-opaque',
  status: 'broken' as const,
};
const input = { scope, inventoryAvailable: true, findings: [finding], checks: [check] };

describe('DocSmith external link result projection', () => {
  it('matches exact source location and destination, including shared destinations across pages', () => {
    const second = {
      ...finding,
      id: 'other-page',
      source: { path: 'docs/other.md', line: 14 },
    };
    const result = evaluateDocSmithExternalLinkResults({
      ...input,
      findings: [finding, second],
      checks: [
        check,
        { ...check, findingId: 'other-page', sourcePath: 'docs/other.md', destinationId: 'dest-2' },
      ],
    });
    expect(result.cards.map((card) => card.externalLinkResults)).toEqual([
      [{ status: 'verified-broken', source: 'static_tool' }],
      [],
    ]);
    expect(result.cards.map((card) => card.evidenceLevel)).toEqual(['static_tool', 'static_tool']);
  });

  it('does not match moved source lines or a check from another page', () => {
    const result = evaluateDocSmithExternalLinkResults({
      ...input,
      checks: [
        { ...check, sourceLine: 15 },
        { ...check, sourcePath: 'docs/other.md' },
      ],
    });
    expect(result.cards[0]?.externalLinkResults).toEqual([]);
    expect(result.cards[0]?.evidenceLevel).toBe('static_tool');
  });

  it('keeps duplicate checks stable and separates non broken outcomes', () => {
    const statuses = [
      'broken',
      'broken',
      'skipped-domain',
      'transient-timeout',
      'restricted-resource',
      'unresolved-redirect',
      'passed',
    ] as const;
    const result = evaluateDocSmithExternalLinkResults({
      ...input,
      checks: statuses.map((status) => ({ ...check, status })),
    });
    expect(result.cards[0]?.externalLinkResults).toEqual([
      { status: 'verified-broken', source: 'static_tool' },
      { status: 'skipped-domain', source: 'static_tool' },
      { status: 'transient-timeout', source: 'static_tool' },
      { status: 'restricted-resource', source: 'static_tool' },
      { status: 'unresolved-redirect', source: 'static_tool' },
      { status: 'passed', source: 'static_tool' },
    ]);
    expect(result.cards[0]?.evidenceLevel).toBe('static_tool');
  });

  it('rejects stale heads and wrong repositories', () => {
    for (const mismatch of [{ headSha: 'b'.repeat(40) }, { repositoryId: 23 }]) {
      expect(() =>
        evaluateDocSmithExternalLinkResults({
          ...input,
          checks: [{ ...check, ...mismatch }],
        }),
      ).toThrow();
    }
  });

  it('reports unavailable inventory as unknown and keeps evidence levels unchanged', () => {
    const result = evaluateDocSmithExternalLinkResults({
      ...input,
      inventoryAvailable: false,
      checks: [],
    });
    expect(result.summary).toContain('unknown');
    expect(result.cards[0]?.externalLinkResults).toEqual([{ status: 'inventory-unavailable' }]);
    expect(result.cards[0]?.evidenceLevel).toBe('static_tool');
  });

  it('does not escalate a static report and includes empty evidence messaging', () => {
    const empty = evaluateDocSmithExternalLinkResults({ ...input, checks: [] });
    expect(empty.summary).toContain('No external link evidence');
    expect(empty.cards[0]?.ciEvidence).toContain('No external link evidence');
    const broken = evaluateDocSmithExternalLinkResults(input);
    expect(broken.cards[0]?.evidenceLevel).toBe('static_tool');
    expect(broken.cards[0]?.ciEvidence).toContain('Matching external link evidence');
  });

  it('does not accept raw destinations, queries, or response bodies', () => {
    expect(() =>
      evaluateDocSmithExternalLinkResults({
        ...input,
        checks: [{ ...check, destination: 'https://example.test/?token=secret' }],
      } as never),
    ).toThrow();
    expect(() =>
      evaluateDocSmithExternalLinkResults({
        ...input,
        checks: [{ ...check, responseBody: 'private response' }],
      } as never),
    ).toThrow();
  });
});
