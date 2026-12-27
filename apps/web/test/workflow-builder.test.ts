import { describe, expect, it } from 'vitest';
import { moveNode, readNodes } from '../app/dashboard/[tenantId]/workflow-builder-data';

const source = JSON.stringify({
  schemaVersion: 1,
  key: 'review',
  version: 1,
  extra: { kept: true },
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    { id: 'end', type: 'finish', dependsOn: ['start'], config: {} },
  ],
});

describe('workflow builder draft ordering', () => {
  it('moves nodes without changing any document or node fields', () => {
    const moved = moveNode(source, 0, 1);
    expect(JSON.parse(moved!)).toEqual({
      ...JSON.parse(source),
      nodes: [...JSON.parse(source).nodes].reverse(),
    });
    expect(readNodes(moved!).map((node) => node.id)).toEqual(['end', 'start']);
  });
  it('keeps reordered documents within the editor size limit', () => {
    const large = JSON.stringify({
      nodes: [
        { id: 'a', type: 'trigger', config: { payload: 'x'.repeat(262000) } },
        { id: 'b', type: 'finish' },
      ],
    });
    const moved = moveNode(large, 0, 1);
    expect(moved).not.toBeNull();
    expect(readNodes(moved!).map((node) => node.id)).toEqual(['b', 'a']);
  });
  it('refuses malformed, oversized, or ambiguous drafts and invalid indices', () => {
    for (const invalid of [
      '{',
      ' '.repeat(256 * 1024 + 1),
      '{}',
      '{"nodes":[{}]}',
      '{"nodes":[{"id":"a","type":"trigger"},{"id":"a","type":"finish"}]}',
    ]) {
      expect(() => readNodes(invalid)).toThrow();
      expect(moveNode(invalid, 0, 1)).toBeNull();
    }
    for (const [from, to] of [
      [-1, 1],
      [0, 2],
      [0.5, 1],
      [0, 0],
    ])
      expect(moveNode(source, from!, to!)).toBeNull();
  });
});
