import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { diffProtobufRpcs, type ProtobufRpcDiagnostic } from '../src/protobuf-rpc-delta.js';

type Case = {
  id: string;
  input: Parameters<typeof diffProtobufRpcs>[0];
  expected: ProtobufRpcDiagnostic[];
  expectedSources: Array<Record<string, unknown>>;
  expectedAdditions: ReturnType<typeof diffProtobufRpcs>['additions'][number][];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/rpc-contract-corpus-v1/corpus.json', import.meta.url),
);
const expectedIds = [
  'request-type-change-with-shared-method-name',
  'server-streaming-direction-change',
  'removed-method',
  'harmless-method-addition',
  'corrected-request-revision',
  'incomplete-service-unavailable',
];
const key = (item: unknown) => JSON.stringify(item);

function score(expected: readonly unknown[], actual: readonly unknown[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => key(label) === key(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

const withoutSources = (items: readonly ProtobufRpcDiagnostic[]) =>
  items.map((item) => {
    const observation = { ...item } as Record<string, unknown>;
    delete observation.beforeSource;
    delete observation.afterSource;
    delete observation.source;
    return observation;
  });
const sources = (items: readonly ProtobufRpcDiagnostic[]) =>
  items.map((item) => ({
    ...('code' in item ? { code: item.code } : {}),
    ...('fullName' in item ? { fullName: item.fullName } : {}),
    ...('methodName' in item ? { methodName: item.methodName } : {}),
    ...('side' in item ? { side: item.side } : {}),
    ...('beforeSource' in item && item.beforeSource ? { beforeSource: item.beforeSource } : {}),
    ...('afterSource' in item && item.afterSource ? { afterSource: item.afterSource } : {}),
    ...('source' in item && item.source ? { source: item.source } : {}),
  }));

describe('ReleaseGuard protobuf RPC corpus v1', () => {
  it('matches exact contracts, checks source references separately, and reports unavailable cases', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const expected: unknown[] = [];
    const actual: unknown[] = [];
    const expectedSourceRefs: Array<Record<string, unknown>> = [];
    const actualSourceRefs: Array<Record<string, unknown>> = [];
    let unavailableCases = 0;
    const expectedAdditions: ReturnType<typeof diffProtobufRpcs>['additions'][number][] = [];
    const actualAdditions: ReturnType<typeof diffProtobufRpcs>['additions'][number][] = [];

    for (const item of corpus.cases) {
      const result = diffProtobufRpcs(item.input);
      expect(result.status === 'inconclusive', `${item.id}: unavailable status`).toBe(
        item.id === 'incomplete-service-unavailable',
      );
      expect(
        score(withoutSources(item.expected), withoutSources(result.diagnostics)).extras,
        `${item.id}: extra diagnostics`,
      ).toBe(0);
      expect(
        score(withoutSources(item.expected), withoutSources(result.diagnostics)).misses,
        `${item.id}: missing diagnostics`,
      ).toBe(0);
      expect(score(item.expectedAdditions, result.additions), `${item.id}: additions`).toEqual({
        truePositives: item.expectedAdditions.length,
        extras: 0,
        misses: 0,
        precision: item.expectedAdditions.length ? 1 : null,
        recall: item.expectedAdditions.length ? 1 : null,
      });

      const unavailable = result.diagnostics.filter(
        (diagnostic) => diagnostic.code === 'incomplete-service',
      );
      unavailableCases += unavailable.length > 0 ? 1 : 0;
      expectedSourceRefs.push(...item.expectedSources);
      actualSourceRefs.push(...sources(result.diagnostics));
      if (result.status === 'compared') {
        expected.push(...withoutSources(item.expected));
        actual.push(...withoutSources(result.diagnostics));
      }
      expectedAdditions.push(...item.expectedAdditions);
      actualAdditions.push(...result.additions);
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(expectedSourceRefs, actualSourceRefs)).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toBe(1);
    expect(score(expectedAdditions, actualAdditions)).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const labeled = withoutSources(corpus.cases[0]!.expected)[0]! as Record<string, unknown>;
    const wrongLabel = [{ ...labeled, methodName: 'WrongMethod' }];
    expect(score(wrongLabel, [expected[0]!])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
