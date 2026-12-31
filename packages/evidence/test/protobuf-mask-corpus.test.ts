import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufFieldMaskPaths,
  type ProtobufFieldMaskBrokenDiagnostic,
  type ProtobufFieldMaskInventory,
  type ProtobufFieldMaskNotice,
  type ProtobufFieldMaskPathEntry,
} from '../src/protobuf-field-mask-paths.js';

type Label = Pick<
  ProtobufFieldMaskBrokenDiagnostic,
  'rootMessage' | 'path' | 'parentMessage' | 'segment' | 'segmentIndex' | 'reason'
>;
type Case = {
  id: string;
  before: string;
  after: string;
  paths: ProtobufFieldMaskPathEntry[];
  labels: Label[];
  notices?: ProtobufFieldMaskNotice[];
};

const fixture = new URL(
  '../../../fixtures/evaluation/protobuf-mask-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as {
  version: number;
  revisions: Record<string, ProtobufFieldMaskInventory>;
  cases: Case[];
};

function reverseInventory(input: ProtobufFieldMaskInventory) {
  return {
    ...input,
    messages: input.messages.toReversed().map((message) => ({
      ...message,
      fields: message.fields.toReversed(),
    })),
  };
}

function replay(item: Case, reverse = false) {
  const before = corpus.revisions[item.before]!;
  const after = corpus.revisions[item.after]!;
  return diffProtobufFieldMaskPaths({
    before: reverse ? reverseInventory(before) : before,
    after: reverse ? reverseInventory(after) : after,
    paths: reverse ? item.paths.toReversed() : item.paths,
  });
}

function key(label: Label) {
  return JSON.stringify([
    label.rootMessage,
    label.path,
    label.parentMessage,
    label.segmentIndex,
    label.segment,
    label.reason,
  ]);
}

function score(expected: Label[], actual: Label[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const finding of actual) {
    const index = remaining.indexOf(key(finding));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('protobuf FieldMask corpus v1', () => {
  it('matches each first break within its PR and scores only conclusive comparisons', () => {
    expect(corpus.version).toBe(1);
    // Pin path and break counts so removing a negative control also fails replay.
    expect(
      corpus.cases.map(({ id, paths, labels }) => [id, paths.length, labels.length]).sort(),
    ).toEqual([
      ['missing-descriptor', 1, 0],
      ['nested-rename', 4, 2],
      ['repaired-masks', 2, 0],
      ['repeated-and-renamed', 1, 1],
      ['repeated-parent', 3, 2],
      ['terminal-and-preexisting', 4, 0],
      ['updated-masks', 2, 0],
    ]);

    const expected: Label[] = [];
    const actual: Label[] = [];
    for (const item of corpus.cases) {
      const result = replay(item);
      expect(replay(item, true), item.id).toEqual(result);
      if (item.id === 'missing-descriptor') {
        expect(result.status).toBe('inconclusive');
        expect(item.notices).toMatchObject([{ code: 'missing-descriptor', side: 'after' }]);
        expect(result.diagnostics).toEqual(item.notices);
        continue;
      }
      expect(result.status, item.id).toBe('compared');
      const findings = result.diagnostics.filter((d) => d.code === 'broken-field-mask-path');
      expect(findings, item.id).toHaveLength(result.diagnostics.length);
      for (const finding of findings) expect(finding.evidenceLevel).toBe('static_tool');
      expect(score(item.labels, findings), item.id).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      expected.push(...item.labels);
      actual.push(...findings);
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects later occurrences, downstream renames and other wrong identities', () => {
    const item = corpus.cases.find(({ id }) => id === 'repeated-and-renamed')!;
    const findings = replay(item).diagnostics.filter((d) => d.code === 'broken-field-mask-path');
    const first = item.labels[0]!;
    const mutations: Partial<Label>[] = [
      { segmentIndex: 1 },
      { segmentIndex: 2, segment: 'title', reason: 'missing-field' },
      { segment: 'title' },
      { rootMessage: 'archive.v1.Node' },
      { path: 'parent.title' },
      { parentMessage: 'archive.v1.Node' },
      { reason: 'non-message-intermediate' },
    ];
    for (const change of mutations) {
      expect(score([{ ...first, ...change }], findings), JSON.stringify(change)).toEqual({
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 0,
        recall: 0,
      });
    }
  });

  it('cannot use a duplicate finding to satisfy a different mask', () => {
    const item = corpus.cases.find(({ id }) => id === 'repeated-parent')!;
    const first = item.labels[0]!;
    expect(score(item.labels, [first, first])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
