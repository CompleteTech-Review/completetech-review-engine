import { describe, expect, it } from 'vitest';
import {
  LOOP_QUERY_REPEATED_PAYLOAD_VERSION,
  compareLoopQueryRepeatedPayload,
  type LoopQueryRepeatedPayloadField,
} from '../src/loop-query-repeated-payload.js';

const field = (
  fieldName: string,
  maxBytes: number | null,
  encoding = 'utf8',
): LoopQueryRepeatedPayloadField => ({
  fieldName,
  maxBytes,
  encoding,
});

const site = (
  functionIdentity: string,
  siteIdentity: string,
  functionName: string,
  line: number,
  rowsPerCall: number | null,
  fields: readonly LoopQueryRepeatedPayloadField[],
  multiplicity: 'unknown' | 'single' | 'repeated' = 'repeated',
  file = 'src/users.ts',
) => ({
  functionIdentity,
  siteIdentity,
  functionName,
  file,
  line,
  multiplicity,
  rowsPerCall,
  fields,
});

const snapshot = (sites: ReturnType<typeof site>[], complete = true) => ({ complete, sites });

const compare = (before: unknown, after: unknown, calls: number | null = 10) =>
  compareLoopQueryRepeatedPayload({
    before: before as never,
    after: after as never,
    calls,
  });

describe('loop query repeated payload', () => {
  it('quantifies increased projected bytes when a narrow field is replaced by a larger one', () => {
    const result = compare(
      snapshot([
        site(
          'fn-1',
          'read-1',
          'loadUsers',
          12,
          5,
          [field('id', 8, 'fixed'), field('flag', 1, 'fixed')],
          'repeated',
          'src/before.ts',
        ),
      ]),
      snapshot([
        site(
          'fn-1',
          'read-1',
          'loadUsers',
          24,
          5,
          [field('id', 8, 'fixed'), field('bio', 256, 'utf8')],
          'repeated',
          'src/after.ts',
        ),
      ]),
      10,
    );

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_REPEATED_PAYLOAD_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'repeated-payload-increased',
          functionIdentity: 'fn-1',
          siteIdentity: 'read-1',
          functionName: 'loadUsers',
          calls: 10,
          before: {
            file: 'src/before.ts',
            line: 12,
            rowsPerCall: 5,
            selectedFieldCount: 2,
            estimatedBytesPerRow: 9,
            estimatedTotalBytes: 450,
          },
          after: {
            file: 'src/after.ts',
            line: 24,
            rowsPerCall: 5,
            selectedFieldCount: 2,
            estimatedBytesPerRow: 264,
            estimatedTotalBytes: 13_200,
          },
          estimatedByteIncrease: 12_750,
          fieldChanges: [
            {
              fieldName: 'bio',
              kind: 'added',
              beforeMaxBytes: null,
              afterMaxBytes: 256,
              byteDelta: 256,
            },
            {
              fieldName: 'flag',
              kind: 'removed',
              beforeMaxBytes: 1,
              afterMaxBytes: null,
              byteDelta: -1,
            },
          ],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports widened existing fields with accurate byte deltas', () => {
    const result = compare(
      snapshot([site('fn-1', 'read-1', 'loadUsers', 10, 2, [field('name', 32, 'utf8')])]),
      snapshot([site('fn-1', 'read-1', 'loadUsers', 10, 2, [field('name', 128, 'utf8')])]),
      4,
    );

    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([
      {
        code: 'repeated-payload-increased',
        functionIdentity: 'fn-1',
        siteIdentity: 'read-1',
        functionName: 'loadUsers',
        calls: 4,
        before: {
          file: 'src/users.ts',
          line: 10,
          rowsPerCall: 2,
          selectedFieldCount: 1,
          estimatedBytesPerRow: 32,
          estimatedTotalBytes: 256,
        },
        after: {
          file: 'src/users.ts',
          line: 10,
          rowsPerCall: 2,
          selectedFieldCount: 1,
          estimatedBytesPerRow: 128,
          estimatedTotalBytes: 1_024,
        },
        estimatedByteIncrease: 768,
        fieldChanges: [
          {
            fieldName: 'name',
            kind: 'widened',
            beforeMaxBytes: 32,
            afterMaxBytes: 128,
            byteDelta: 96,
          },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores reordered fields when per-field bounds are unchanged', () => {
    const result = compare(
      snapshot([
        site('fn-1', 'read-1', 'loadUsers', 12, 5, [
          field('id', 8, 'fixed'),
          field('email', 64, 'utf8'),
          field('avatar', 512, 'binary'),
        ]),
      ]),
      snapshot([
        site('fn-1', 'read-1', 'loadUsers', 18, 5, [
          field('avatar', 512, 'binary'),
          field('id', 8, 'fixed'),
          field('email', 64, 'utf8'),
        ]),
      ]),
      10,
    );

    expect(result).toEqual({
      validatorVersion: LOOP_QUERY_REPEATED_PAYLOAD_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('reports no increase for equal total bytes across different field projections', () => {
    const result = compare(
      snapshot([
        site('fn-1', 'read-1', 'loadUsers', 12, 5, [
          field('code', 16, 'fixed'),
          field('tag', 16, 'utf8'),
        ]),
      ]),
      snapshot([
        site('fn-1', 'read-1', 'loadUsers', 12, 5, [
          field('digest', 24, 'binary'),
          field('flag', 8, 'fixed'),
        ]),
      ]),
      10,
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports no increase when rows per call is zero', () => {
    const result = compare(
      snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 0, [field('id', 8, 'fixed')])]),
      snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 0, [field('bio', 1024, 'utf8')])]),
      10,
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps different functions sharing the same site name separate', () => {
    const result = compare(
      snapshot([site('fn-a', 'query', 'loadUsers', 3, 5, [field('id', 8, 'fixed')])]),
      snapshot([site('fn-b', 'query', 'loadUsers', 9, 5, [field('bio', 256, 'utf8')])]),
      10,
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores single and unknown multiplicity sites', () => {
    const result = compare(
      snapshot([
        site('fn-1', 'single-read', 'loadOne', 5, 1, [field('id', 8, 'fixed')], 'single'),
        site('fn-2', 'unknown-read', 'loadMaybe', 9, 5, [field('id', 8, 'fixed')], 'unknown'),
      ]),
      snapshot([
        site('fn-1', 'single-read', 'loadOne', 5, 1, [field('bio', 256, 'utf8')], 'single'),
        site('fn-2', 'unknown-read', 'loadMaybe', 9, 5, [field('bio', 256, 'utf8')], 'unknown'),
      ]),
      10,
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('treats partial metadata, unknown widths, duplicates, unsupported encodings, and overflow as unavailable', () => {
    expect(
      compare(
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', 8, 'fixed')])], false),
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('bio', 64, 'utf8')])]),
        10,
      ),
    ).toEqual({
      validatorVersion: LOOP_QUERY_REPEATED_PAYLOAD_VERSION,
      status: 'unavailable',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'unavailable', reason: 'incomplete-snapshot' }],
    });

    expect(
      compare(
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', 8, 'fixed')])]),
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('bio', 64, 'utf8')])]),
        null,
      ),
    ).toEqual({
      validatorVersion: LOOP_QUERY_REPEATED_PAYLOAD_VERSION,
      status: 'unavailable',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'unavailable', reason: 'missing-workload' }],
    });

    expect(
      compare(
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, null, [field('id', 8, 'fixed')])]),
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('bio', 64, 'utf8')])]),
        10,
      ),
    ).toMatchObject({
      status: 'unavailable',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'unavailable',
          reason: 'unknown-rows-per-call',
          functionIdentity: 'fn-1',
          siteIdentity: 'read-1',
        },
      ],
    });

    expect(
      compare(
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', null, 'utf8')])]),
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('bio', 64, 'utf8')])]),
        10,
      ),
    ).toMatchObject({
      status: 'unavailable',
      diagnostics: [
        {
          code: 'unavailable',
          reason: 'unknown-field-width',
          functionIdentity: 'fn-1',
          siteIdentity: 'read-1',
        },
      ],
    });

    expect(
      compare(
        snapshot([
          site('fn-1', 'read-1', 'loadUsers', 12, 5, [
            field('id', 8, 'fixed'),
            field('id', 8, 'fixed'),
          ]),
        ]),
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('bio', 64, 'utf8')])]),
        10,
      ),
    ).toMatchObject({
      status: 'unavailable',
      diagnostics: [
        {
          code: 'unavailable',
          reason: 'duplicate-projection',
          functionIdentity: 'fn-1',
          siteIdentity: 'read-1',
        },
      ],
    });

    expect(
      compare(
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', 8, 'fixed')])]),
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('blob', 64, 'compressed')])]),
        10,
      ),
    ).toMatchObject({
      status: 'unavailable',
      diagnostics: [
        {
          code: 'unavailable',
          reason: 'unsupported-encoding',
          functionIdentity: 'fn-1',
          siteIdentity: 'read-1',
        },
      ],
    });

    const maxSafe = Number.MAX_SAFE_INTEGER;
    expect(
      compare(
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 1, [field('a', maxSafe, 'binary')])]),
        snapshot([
          site('fn-1', 'read-1', 'loadUsers', 12, 1, [
            field('a', maxSafe, 'binary'),
            field('b', 1, 'binary'),
          ]),
        ]),
        1,
      ),
    ).toMatchObject({
      status: 'unavailable',
      diagnostics: [
        {
          code: 'unavailable',
          reason: 'arithmetic-overflow',
          functionIdentity: 'fn-1',
          siteIdentity: 'read-1',
        },
      ],
    });

    expect(
      compare(
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 2, [field('a', maxSafe, 'binary')])]),
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 2, [field('a', maxSafe, 'binary')])]),
        1,
      ),
    ).toMatchObject({
      status: 'unavailable',
      diagnostics: [
        {
          code: 'unavailable',
          reason: 'arithmetic-overflow',
          functionIdentity: 'fn-1',
          siteIdentity: 'read-1',
        },
      ],
    });
  });

  it('rejects duplicate site identities, contradictory function names, and invalid numbers', () => {
    expect(() =>
      compare(
        snapshot([
          site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', 8, 'fixed')]),
          site('fn-1', 'read-1', 'loadUsers', 14, 5, [field('id', 8, 'fixed')]),
        ]),
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', 8, 'fixed')])]),
      ),
    ).toThrow(/duplicate/);

    expect(() =>
      compare(
        snapshot([
          site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', 8, 'fixed')]),
          site('fn-1', 'read-2', 'otherName', 14, 5, [field('id', 8, 'fixed')]),
        ]),
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', 8, 'fixed')])]),
      ),
    ).toThrow(/contradictory/);

    expect(() =>
      compare(
        snapshot([
          site('fn-1', 'read-1', 'loadUsers', 12, Number.POSITIVE_INFINITY, [
            field('id', 8, 'fixed'),
          ]),
        ]),
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', 8, 'fixed')])]),
      ),
    ).toThrow();

    expect(() =>
      compare(
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', -1, 'fixed')])]),
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', 8, 'fixed')])]),
      ),
    ).toThrow();

    expect(() =>
      compare(
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', 8, 'fixed')])]),
        snapshot([site('fn-1', 'read-1', 'loadUsers', 12, 5, [field('id', 8, 'fixed')])]),
        -1,
      ),
    ).toThrow();
  });
});
