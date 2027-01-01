import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { diffProtobufMessageRemovals } from '../src/protobuf-message-removals.js';
import { diffProtobufServiceRemovals } from '../src/protobuf-service-removals.js';

type Input = {
  before: Parameters<typeof diffProtobufMessageRemovals>[0]['before'] &
    Parameters<typeof diffProtobufServiceRemovals>[0]['before'];
  after: Parameters<typeof diffProtobufMessageRemovals>[0]['after'] &
    Parameters<typeof diffProtobufServiceRemovals>[0]['after'];
};
type Diagnostic = object;
type Case = {
  id: string;
  input: Input;
  expected: { messages: Diagnostic[]; services: Diagnostic[] };
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/protobuf-container-loss-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'retained-identities-moved-and-members-edited',
  'message-and-service-removed-together',
  'restored-head-keeps-declarations',
  'incomplete-before-with-complete-head',
  'unknown-before-with-complete-head',
  'incomplete-after-suppresses-removal-claims',
  'unknown-after-suppresses-removal-claims',
];
const key = (value: unknown): string =>
  JSON.stringify(value, (_name, item: unknown) => {
    if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
      return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b)));
    }
    return item;
  });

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

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('ReleaseGuard protobuf container loss corpus v1', () => {
  it('replays hand-labeled message and service removals with one-to-one scores', () => {
    const corpus = loadCorpus();
    const expected = { messages: [] as Diagnostic[], services: [] as Diagnostic[] };
    const actual = { messages: [] as Diagnostic[], services: [] as Diagnostic[] };
    let uncertainCases = 0;

    for (const item of corpus.cases) {
      const messageResult = diffProtobufMessageRemovals({
        before: {
          status: item.input.before.status ?? 'complete',
          messages: item.input.before.messages,
        },
        after: {
          status: item.input.after.status ?? 'complete',
          messages: item.input.after.messages,
        },
      });
      const serviceResult = diffProtobufServiceRemovals({
        before: {
          status: item.input.before.status ?? 'complete',
          services: item.input.before.services,
        },
        after: {
          status: item.input.after.status ?? 'complete',
          services: item.input.after.services,
        },
      });
      const expectedStatus =
        (item.input.before.status ?? 'complete') === 'complete' &&
        (item.input.after.status ?? 'complete') === 'complete'
          ? 'compared'
          : 'inconclusive';
      expect(messageResult.status, `${item.id}: message status`).toBe(expectedStatus);
      expect(serviceResult.status, `${item.id}: service status`).toBe(expectedStatus);
      expect(
        score(item.expected.messages, messageResult.diagnostics),
        `${item.id}: message labels`,
      ).toMatchObject({
        extras: 0,
        misses: 0,
      });
      expect(
        score(item.expected.services, serviceResult.diagnostics),
        `${item.id}: service labels`,
      ).toMatchObject({
        extras: 0,
        misses: 0,
      });

      if (expectedStatus === 'inconclusive') {
        uncertainCases++;
        continue;
      }
      expected.messages.push(...item.expected.messages);
      expected.services.push(...item.expected.services);
      actual.messages.push(...messageResult.diagnostics);
      actual.services.push(...serviceResult.diagnostics);
    }

    expect(score(expected.messages, actual.messages)).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(expected.services, actual.services)).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(uncertainCases).toBe(4);
    console.info('ReleaseGuard protobuf container loss complete-comparison scores', {
      messages: { truePositives: 1, extras: 0, misses: 0, precision: 1, recall: 1 },
      services: { truePositives: 1, extras: 0, misses: 0, precision: 1, recall: 1 },
      uncertainCases,
    });
  });

  it('detects a drifted full-name label', () => {
    const corpus = loadCorpus();
    const removalCase = corpus.cases.find(
      ({ id }) => id === 'message-and-service-removed-together',
    )!;
    const actual = diffProtobufMessageRemovals({
      before: { status: 'complete', messages: removalCase.input.before.messages },
      after: { status: 'complete', messages: removalCase.input.after.messages },
    }).diagnostics;
    const wrongLabel = [
      { ...removalCase.expected.messages[0]!, fullName: 'fictional.beta.v1.Record' },
    ];
    expect(score(wrongLabel, actual)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
