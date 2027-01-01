import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assessDataStewardPanderaChecks } from '../src/datasteward-pandera-checks.js';

const scope = { installationId: 11, repositoryId: 23, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-col-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
};

type CheckScope = { kind: 'dataframe' } | { kind: 'column'; name: string };

const expectedRef = (
  datasetId: string,
  schemaRevision: string,
  checkScope: CheckScope,
  checkId: string,
) =>
  `pandera:${createHash('sha256')
    .update(JSON.stringify([datasetId, schemaRevision, checkScope, checkId]))
    .digest('hex')
    .slice(0, 32)}`;

const makeCheck = (overrides: {
  datasetId?: string;
  schemaRevision?: string;
  scope?: CheckScope;
  checkId?: string;
  status?: 'failed' | 'passed' | 'schema_loading_error' | 'skipped' | 'unknown';
  failureCount?: number;
  attribution?: {
    findingId: string;
    datasetId: string;
    schemaRevision: string;
    scope: CheckScope;
    checkId: string;
  } | null;
}) => {
  const datasetId = overrides.datasetId ?? 'orders';
  const schemaRevision = overrides.schemaRevision ?? 'v3';
  const checkScope = overrides.scope ?? { kind: 'column' as const, name: 'amount' };
  const checkId = overrides.checkId ?? 'not_null';
  const attribution =
    overrides.attribution === undefined
      ? { findingId: finding.id, datasetId, schemaRevision, scope: checkScope, checkId }
      : overrides.attribution;
  return {
    datasetId,
    schemaRevision,
    scope: checkScope,
    checkId,
    status: overrides.status ?? 'failed',
    failureCount: overrides.failureCount ?? 2,
    attribution,
  };
};

const assess = (
  checks: unknown[],
  options: {
    complete?: boolean;
    reviewScope?: unknown;
    datasetId?: string;
    schemaRevision?: string;
  } = {},
) =>
  assessDataStewardPanderaChecks(
    {
      scope,
      finding,
      complete: options.complete ?? true,
      datasetId: options.datasetId ?? 'orders',
      schemaRevision: options.schemaRevision ?? 'v3',
      checks,
    },
    options.reviewScope ?? scope,
  );

describe('Pandera column identity preservation', () => {
  it('keeps columns differing only by leading or trailing space distinct through refs and promotion', () => {
    const plain = makeCheck({ scope: { kind: 'column', name: 'amount' } });
    const leading = makeCheck({ scope: { kind: 'column', name: ' amount' } });
    const trailing = makeCheck({ scope: { kind: 'column', name: 'amount ' } });

    const result = assess([plain, leading, trailing]);

    const expectedRefs = [
      expectedRef('orders', 'v3', { kind: 'column', name: 'amount' }, 'not_null'),
      expectedRef('orders', 'v3', { kind: 'column', name: ' amount' }, 'not_null'),
      expectedRef('orders', 'v3', { kind: 'column', name: 'amount ' }, 'not_null'),
    ].sort();

    expect(new Set(expectedRefs).size).toBe(3);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(expectedRefs);
    expect(JSON.stringify(result)).not.toContain('amount');
  });

  it('allows distinct outcomes for columns differing only by leading or trailing space', () => {
    const failedLeading = makeCheck({
      scope: { kind: 'column', name: ' amount' },
      status: 'failed',
      failureCount: 3,
    });
    const passedPlain = makeCheck({
      scope: { kind: 'column', name: 'amount' },
      status: 'passed',
      failureCount: 0,
      attribution: null,
    });
    const skippedTrailing = makeCheck({
      scope: { kind: 'column', name: 'amount ' },
      status: 'skipped',
      failureCount: 0,
      attribution: null,
    });

    const result = assess([failedLeading, passedPlain, skippedTrailing]);

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual([
      expectedRef('orders', 'v3', { kind: 'column', name: ' amount' }, 'not_null'),
    ]);
  });

  it('does not promote when attribution points to a column differing only by whitespace', () => {
    const checkWithTrailingAttr = makeCheck({
      scope: { kind: 'column', name: 'amount' },
      attribution: {
        findingId: finding.id,
        datasetId: 'orders',
        schemaRevision: 'v3',
        scope: { kind: 'column', name: 'amount ' },
        checkId: 'not_null',
      },
    });
    const checkWithLeadingAttr = makeCheck({
      scope: { kind: 'column', name: 'amount' },
      checkId: 'positive',
      attribution: {
        findingId: finding.id,
        datasetId: 'orders',
        schemaRevision: 'v3',
        scope: { kind: 'column', name: ' amount' },
        checkId: 'positive',
      },
    });

    const result = assess([checkWithTrailingAttr, checkWithLeadingAttr]);

    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.evidenceRefs).toEqual([]);
  });

  it('deduplicates identical exact column tuples into one evidence ref', () => {
    const spaced = makeCheck({ scope: { kind: 'column', name: 'amount ' }, failureCount: 2 });
    const exactDuplicate = makeCheck({
      scope: { kind: 'column', name: 'amount ' },
      failureCount: 2,
    });

    const result = assess([spaced, exactDuplicate]);

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual([
      expectedRef('orders', 'v3', { kind: 'column', name: 'amount ' }, 'not_null'),
    ]);
  });

  it('rejects conflicting outcomes for the same exact column tuple', () => {
    const failed = makeCheck({
      scope: { kind: 'column', name: ' amount' },
      status: 'failed',
      failureCount: 1,
    });
    const passed = makeCheck({
      scope: { kind: 'column', name: ' amount' },
      status: 'passed',
      failureCount: 0,
    });

    expect(() => assess([failed, passed])).toThrow('Conflicting Pandera validation observations');
  });

  it('rejects whitespace-only and empty column names in check scope or attribution', () => {
    for (const invalidName of ['', '   ', '\t\n']) {
      expect(() => assess([makeCheck({ scope: { kind: 'column', name: invalidName } })])).toThrow(
        'Invalid Pandera validation summary',
      );
      expect(() =>
        assess([
          makeCheck({
            scope: { kind: 'column', name: 'amount' },
            attribution: {
              findingId: finding.id,
              datasetId: 'orders',
              schemaRevision: 'v3',
              scope: { kind: 'column', name: invalidName },
              checkId: 'not_null',
            },
          }),
        ]),
      ).toThrow('Invalid Pandera validation summary');
    }
  });

  it('keeps dataframe checks distinct from column checks and blocks cross-kind attribution', () => {
    const dfCheck = makeCheck({ scope: { kind: 'dataframe' } });
    const colCheck = makeCheck({ scope: { kind: 'column', name: 'dataframe' } });
    const mismatched = makeCheck({
      scope: { kind: 'dataframe' },
      checkId: 'cross_kind',
      attribution: {
        findingId: finding.id,
        datasetId: 'orders',
        schemaRevision: 'v3',
        scope: { kind: 'column', name: 'dataframe' },
        checkId: 'cross_kind',
      },
    });

    const result = assess([dfCheck, colCheck, mismatched]);

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(
      [
        expectedRef('orders', 'v3', { kind: 'dataframe' }, 'not_null'),
        expectedRef('orders', 'v3', { kind: 'column', name: 'dataframe' }, 'not_null'),
      ].sort(),
    );
  });

  it('retains existing datasetId and schemaRevision trimming and matching constraints', () => {
    const trimmedMatch = makeCheck({
      datasetId: ' orders ',
      schemaRevision: ' v3 ',
      scope: { kind: 'column', name: ' amount ' },
      attribution: {
        findingId: finding.id,
        datasetId: 'orders',
        schemaRevision: 'v3',
        scope: { kind: 'column', name: ' amount ' },
        checkId: 'not_null',
      },
    });

    const result = assess([trimmedMatch], { datasetId: 'orders', schemaRevision: 'v3' });
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual([
      expectedRef('orders', 'v3', { kind: 'column', name: ' amount ' }, 'not_null'),
    ]);

    expect(() => assess([makeCheck({ datasetId: '   ' })])).toThrow(
      'Invalid Pandera validation summary',
    );
    expect(() => assess([makeCheck({ schemaRevision: '   ' })])).toThrow(
      'Invalid Pandera validation summary',
    );

    const wrongRevision = makeCheck({ schemaRevision: 'v2' });
    expect(assess([wrongRevision])).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
  });

  it('promotes only the authorized failed tuple and rejects unauthorized scopes or raw values', () => {
    const authorized = makeCheck({
      scope: { kind: 'column', name: 'amount ' },
      status: 'failed',
      failureCount: 1,
    });
    const wrongFinding = makeCheck({
      scope: { kind: 'column', name: 'amount' },
      attribution: {
        findingId: 'other-finding',
        datasetId: 'orders',
        schemaRevision: 'v3',
        scope: { kind: 'column', name: 'amount' },
        checkId: 'not_null',
      },
    });
    const unattributed = makeCheck({
      scope: { kind: 'column', name: ' amount' },
      attribution: null,
    });

    const result = assess([authorized, wrongFinding, unattributed]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual([
      expectedRef('orders', 'v3', { kind: 'column', name: 'amount ' }, 'not_null'),
    ]);

    expect(() => assess([authorized], { reviewScope: { ...scope, repositoryId: 24 } })).toThrow(
      'DataSteward CI evidence scope mismatch',
    );
    expect(() =>
      assess([authorized], { reviewScope: { ...scope, headSha: 'b'.repeat(40) } }),
    ).toThrow('DataSteward CI evidence scope mismatch');
    expect(() => assess([{ ...authorized, rows: [{ amount: 1 }] }])).toThrow(
      'Invalid Pandera validation summary',
    );
    expect(() => assess([{ ...authorized, failureValues: ['synthetic-value'] }])).toThrow(
      'Invalid Pandera validation summary',
    );
  });

  it('reports card and summary wording for empty and incomplete collections', () => {
    const emptyComplete = assess([], { complete: true });
    expect(emptyComplete.card).toBe('No CI evidence is available for this review.');
    expect(emptyComplete.summary).toBe(emptyComplete.card);

    const emptyIncomplete = assess([], { complete: false });
    expect(emptyIncomplete.card).toBe(
      'CI evidence availability is unknown. The snapshot is incomplete.',
    );
    expect(emptyIncomplete.summary).toBe(emptyIncomplete.card);

    const unmatchedIncomplete = assess(
      [
        makeCheck({
          scope: { kind: 'column', name: 'amount ' },
          status: 'passed',
          failureCount: 0,
        }),
      ],
      { complete: false },
    );
    expect(unmatchedIncomplete.evidenceLevel).toBe('model_inferred');
    expect(unmatchedIncomplete.card).toBe(
      'CI evidence is available, but none of the available records reproduces this finding. The snapshot is incomplete.',
    );
    expect(unmatchedIncomplete.summary).toBe(unmatchedIncomplete.card);

    const matchedIncomplete = assess([makeCheck({ scope: { kind: 'column', name: 'amount ' } })], {
      complete: false,
    });
    expect(matchedIncomplete.evidenceLevel).toBe('test_reproduced');
    expect(matchedIncomplete.card).toBe(
      'Matching CI evidence supports this finding. The snapshot is incomplete.',
    );
    expect(matchedIncomplete.summary).toBe(matchedIncomplete.card);
  });
});
