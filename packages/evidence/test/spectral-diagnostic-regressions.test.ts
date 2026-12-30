import { describe, expect, it } from 'vitest';
import { compareSpectralDiagnosticRegressions } from '../src/spectral-diagnostic-regressions.js';
import type { SpectralChangeDiagnostic } from '../src/spectral-change-evidence.js';

const diag = (line: number, severity = 1, rule = 'rule-a'): SpectralChangeDiagnostic => ({
  rule,
  severity,
  toolVersion: '6.14.1',
  location: { path: 'api.yaml', start: { line, column: 2 }, end: { line, column: 8 } },
  change: 'changed_line',
  evidenceLevel: 'static_tool',
  evidence: { source: 'static_tool', tier: 0 },
});
const observation = (id: string, doc: string, line: number, severity = 1, rule = 'rule-a') => ({
  id,
  documentId: doc,
  diagnostic: diag(line, severity, rule),
});
const snap = (
  observations: ReturnType<typeof observation>[],
  options: { complete?: boolean; version?: string; ruleset?: string; docs?: string[] } = {},
) => ({
  complete: options.complete ?? true,
  toolVersion: options.version ?? '6.14.1',
  ruleset: options.ruleset ?? 'rules-v1',
  reviewedDocuments: options.docs ?? ['doc-a'],
  observations,
});
const compare = (
  before: ReturnType<typeof snap>,
  after: ReturnType<typeof snap>,
  occurrences: { base: string; head: string }[] = [],
) =>
  compareSpectralDiagnosticRegressions({
    base: before,
    head: after,
    documents: [{ base: 'doc-a', head: 'doc-a' }],
    occurrences,
  });

describe('Spectral diagnostic regressions', () => {
  it('matches an explicitly corresponding moved warning and preserves the head projection', () => {
    const result = compare(
      snap([observation('b1', 'doc-a', 2)]),
      snap([observation('h1', 'doc-a', 48)]),
      [{ base: 'b1', head: 'h1' }],
    );
    expect(result.unchanged[0]?.diagnostic.location.start.line).toBe(48);
    expect(result.unchanged[0]?.diagnostic.change).toBe('changed_line');
    expect(result.severityIncreases).toEqual([]);
  });

  it('reports a warning becoming an error because lower Spectral values are more severe', () => {
    const result = compare(
      snap([observation('b1', 'doc-a', 2, 1)]),
      snap([observation('h1', 'doc-a', 2, 0)]),
      [{ base: 'b1', head: 'h1' }],
    );
    expect(result.severityIncreases).toMatchObject([{ severity: 0, previousSeverity: 1 }]);
  });

  it('keeps repeated observations ambiguous instead of inferring occurrence identity', () => {
    const result = compare(
      snap([observation('b1', 'doc-a', 2)]),
      snap([observation('h1', 'doc-a', 2), observation('h2', 'doc-a', 2)]),
    );
    expect(result.ambiguous.map(({ id }) => id)).toEqual(['h1', 'h2']);
    expect(result.newRules).toEqual([]);
  });

  it('does not report an explicitly matched unchanged control as new', () => {
    const result = compare(
      snap([observation('b1', 'doc-a', 2), observation('b2', 'doc-a', 5, 2, 'rule-b')]),
      snap([observation('h1', 'doc-a', 2), observation('h2', 'doc-a', 9, 2, 'rule-b')]),
      [
        { base: 'b1', head: 'h1' },
        { base: 'b2', head: 'h2' },
      ],
    );
    expect(result.unchanged.map(({ id }) => id)).toEqual(['h1', 'h2']);
    expect(result.newRules).toEqual([]);
  });

  it('separates a configuration change and incomplete runs from clean comparisons', () => {
    const before = snap([observation('b1', 'doc-a', 2)]);
    const configChanged = compare(
      before,
      snap([observation('h1', 'doc-a', 2)], { ruleset: 'rules-v2' }),
      [{ base: 'b1', head: 'h1' }],
    );
    expect(configChanged).toMatchObject({
      comparable: false,
      configurationChanged: true,
      incomplete: [{ id: 'h1' }],
    });
    const incomplete = compare(
      snap([], { complete: false }),
      snap([observation('h1', 'doc-a', 2)]),
    );
    expect(incomplete.incomplete.map(({ id }) => id)).toEqual(['h1']);
  });

  it('retains observations from documents outside either reviewed inventory as unreviewed', () => {
    const result = compare(snap([]), snap([observation('h1', 'external', 2)]));
    expect(result.unreviewed.map(({ documentId }) => documentId)).toEqual(['external']);
    expect(result.newRules).toEqual([]);
  });

  it('does not copy arbitrary message or source fields from supplied records', () => {
    const finding = {
      ...observation('h1', 'doc-a', 2),
      diagnostic: { ...diag(2), message: 'private text', source: 'private excerpt' },
    };
    const result = compare(snap([]), snap([finding]));
    expect(JSON.stringify(result)).not.toContain('private');
  });
});
