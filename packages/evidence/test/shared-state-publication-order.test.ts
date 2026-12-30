import { describe, expect, it } from 'vitest';
import {
  compareSharedStatePublicationOrder,
  type SharedStatePublicationGraph,
} from '../src/shared-state-publication-order.js';

const location = (line: number) => ({ file: 'service.ts', line, column: 1 });
const graph = (
  objectId: string,
  nodes: SharedStatePublicationGraph['nodes'],
  options: Partial<SharedStatePublicationGraph> = {},
): SharedStatePublicationGraph => ({
  objectId,
  complete: true,
  aliasesResolved: true,
  entryNodeId: 'entry',
  requiredFields: ['id', 'payload'],
  nodes,
  ...options,
});
const init = (id: string, fields: string[], successors: string[]) => ({
  nodeId: id,
  initializes: fields,
  successors,
});
const publish = (id: string, siteId: string, line: number, successors: string[]) => ({
  nodeId: id,
  initializes: [],
  successors,
  publication: { siteId, location: location(line) },
});
const compare = (before: SharedStatePublicationGraph[], after: SharedStatePublicationGraph[]) =>
  compareSharedStatePublicationOrder({ before, after });

describe('offline shared-state publication order', () => {
  it('finds fields lost on one branching path and reports retained publication locations', () => {
    const before = graph('object', [
      init('entry', [], ['left', 'right']),
      init('left', ['id', 'payload'], ['publish']),
      init('right', ['id', 'payload'], ['publish']),
      publish('publish', 'site', 20, []),
    ]);
    const after = graph('object', [
      init('entry', [], ['left', 'right']),
      init('left', ['id', 'payload'], ['publish']),
      init('right', ['id'], ['publish']),
      publish('publish', 'site', 25, []),
    ]);
    expect(compare([before], [after]).findings).toEqual([
      expect.objectContaining({
        objectId: 'object',
        siteId: 'site',
        lostFields: ['payload'],
        location: location(25),
        evidenceLevel: 'model_inferred',
      }),
    ]);
  });

  it('handles early returns and loop back edges with definite initialization', () => {
    const returnedEarly = graph('object', [
      init('entry', [], ['return', 'initialize']),
      init('return', [], []),
      init('initialize', ['id', 'payload'], ['publish']),
      publish('publish', 'site', 20, []),
    ]);
    const unchanged = graph('object', [
      init('entry', ['id'], ['loop']),
      init('loop', ['payload'], ['loop', 'publish']),
      publish('publish', 'site', 21, []),
    ]);
    expect(compare([returnedEarly], [returnedEarly]).findings).toEqual([]);
    expect(compare([unchanged], [unchanged]).findings).toEqual([]);
    const lostOnLoopEntry = graph('object', [
      init('entry', ['id'], ['loop']),
      init('loop', [], ['loop', 'publish']),
      publish('publish', 'site', 22, []),
    ]);
    expect(compare([unchanged], [lostOnLoopEntry]).findings[0]?.lostFields).toEqual(['payload']);
  });

  it('keeps objects with identical field names separate', () => {
    const initialized = graph('one', [
      init('entry', ['id', 'payload'], ['pub']),
      publish('pub', 'site-one', 10, []),
    ]);
    const other = graph('two', [
      init('entry', ['id'], ['pub']),
      publish('pub', 'site-two', 11, []),
    ]);
    const changed = graph('one', [
      init('entry', ['id'], ['pub']),
      publish('pub', 'site-one', 12, []),
    ]);
    expect(compare([initialized, other], [changed, other]).findings).toEqual([
      expect.objectContaining({ objectId: 'one', lostFields: ['payload'] }),
    ]);
  });

  it('ignores unreachable publication sites', () => {
    const before = graph('object', [
      init('entry', ['id'], ['done']),
      publish('dead', 'site', 10, []),
      init('done', [], []),
    ]);
    const after = graph('object', [
      init('entry', [], ['done']),
      publish('dead', 'site', 11, []),
      init('done', [], []),
    ]);
    expect(compare([before], [after]).findings).toEqual([]);
  });

  it('marks unresolved aliases and incomplete graphs inconclusive', () => {
    const complete = graph('object', [
      init('entry', ['id', 'payload'], ['site-node']),
      publish('site-node', 'site', 10, []),
    ]);
    const incomplete = graph('object', complete.nodes, { complete: false });
    const unresolved = graph('object', complete.nodes, { aliasesResolved: false });
    for (const candidate of [incomplete, unresolved]) {
      const result = compare([complete], [candidate]);
      expect(result.findings).toEqual([]);
      expect(result.inconclusive.length).toBeGreaterThan(0);
    }
  });

  it('does not flag a corrected head and requires the same publication site to persist', () => {
    const before = graph('object', [
      init('entry', ['id', 'payload'], ['pub']),
      publish('pub', 'site', 10, []),
    ]);
    const lost = graph('object', [init('entry', ['id'], ['pub']), publish('pub', 'site', 11, [])]);
    expect(compare([before], [lost]).findings).toHaveLength(1);
    expect(compare([lost], [before]).findings).toEqual([]);
    expect(
      compare(
        [before],
        [
          graph('object', lost.nodes, {
            nodes: [init('entry', ['id'], ['pub']), publish('pub', 'new-site', 11, [])],
          }),
        ],
      ).findings,
    ).toEqual([]);
  });
});
