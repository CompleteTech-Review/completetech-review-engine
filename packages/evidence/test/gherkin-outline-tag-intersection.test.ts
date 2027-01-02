import { describe, expect, it } from 'vitest';
import {
  detectGherkinOutlineTagIntersectionLoss,
  GHERKIN_OUTLINE_TAG_INTERSECTION_VERSION,
  type GherkinTagSnapshot,
} from '../src/gherkin-outline-tag-intersection.js';

const ref = { kind: 'project_requirement' as const, identifier: 'acme/roadmap/REQ-1' };
const targets = [ref];
const group = { requirement: ref, requiredTags: ['@fast', '@db'] };
const outline = (blocks: GherkinTagSnapshot['outlines'][number]['blocks'], tags = ['@base']) => ({
  id: 'outline-1',
  path: 'features/a.feature',
  line: 10,
  name: 'sample',
  featureTags: ['@base'],
  rule: { id: 'rule-1', tags: [] },
  tags,
  references: [ref],
  blocks,
});
const block = (id: string, tags: string[], rows: { id: string; line: number }[]) => ({
  id,
  line: id === 'block-1' ? 20 : 30,
  tags,
  references: [],
  rows,
});
const snapshot = (...outlines: GherkinTagSnapshot['outlines']) => ({ outlines, complete: true });
const input = (
  before: GherkinTagSnapshot,
  after: GherkinTagSnapshot,
  inventoryComplete = true,
) => ({
  before,
  after,
  tagGroups: [group],
  linkedTargets: targets,
  inventoryComplete,
});

describe('Gherkin outline tag intersection loss', () => {
  it('reports a conjunction loss when each tag still exists elsewhere in the outline', () => {
    const before = snapshot(
      outline([block('block-1', ['@fast', '@db'], [{ id: 'row-1', line: 22 }])]),
    );
    const after = snapshot(
      outline([
        block('block-1', ['@fast'], [{ id: 'row-1', line: 22 }]),
        block('block-2', ['@db'], [{ id: 'row-2', line: 32 }]),
      ]),
    );
    const result = detectGherkinOutlineTagIntersectionLoss(input(before, after));
    expect(result.version).toBe(GHERKIN_OUTLINE_TAG_INTERSECTION_VERSION);
    expect(result.losses).toMatchObject([
      {
        rowId: 'row-1',
        requirement: ref,
        requiredTags: ['@db', '@fast'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('uses inherited effective tags and reports moving a tag up a level as retained', () => {
    const before = snapshot(
      outline([block('block-1', ['@db'], [{ id: 'row-1', line: 22 }])], ['@fast']),
    );
    const after = snapshot({
      ...outline([block('block-1', [], [{ id: 'row-1', line: 22 }])], ['@fast', '@db']),
    });
    expect(detectGherkinOutlineTagIntersectionLoss(input(before, after)).losses).toEqual([]);
  });

  it('handles row reordering by stable row identity', () => {
    const before = snapshot(
      outline([
        block(
          'block-1',
          ['@fast', '@db'],
          [
            { id: 'row-a', line: 22 },
            { id: 'row-b', line: 23 },
          ],
        ),
      ]),
    );
    const after = snapshot(
      outline([
        block(
          'block-1',
          ['@fast'],
          [
            { id: 'row-b', line: 22 },
            { id: 'row-a', line: 23 },
          ],
        ),
        block('block-2', ['@db'], [{ id: 'row-c', line: 32 }]),
      ]),
    );
    expect(
      detectGherkinOutlineTagIntersectionLoss(input(before, after)).losses.map((x) => [
        x.rowId,
        x.before.line,
        x.after.line,
      ]),
    ).toEqual([
      ['row-b', 23, 22],
      ['row-a', 22, 23],
    ]);
  });

  it('does not report absent rows, absent tags, unauthorized references, or unresolved incomplete inventories', () => {
    const before = snapshot(
      outline([block('block-1', ['@fast', '@db'], [{ id: 'row-1', line: 22 }])]),
    );
    const missingRow = snapshot(outline([block('block-1', ['@fast'], [])]));
    expect(detectGherkinOutlineTagIntersectionLoss(input(before, missingRow)).losses).toEqual([]);
    const missingTag = snapshot(
      outline([block('block-1', ['@fast'], [{ id: 'row-1', line: 22 }])]),
    );
    expect(detectGherkinOutlineTagIntersectionLoss(input(before, missingTag)).losses).toEqual([]);
    expect(
      detectGherkinOutlineTagIntersectionLoss({ ...input(before, missingTag), linkedTargets: [] })
        .losses,
    ).toEqual([]);
    const incompleteInventory = detectGherkinOutlineTagIntersectionLoss({
      ...input(before, missingTag, false),
      linkedTargets: [],
    });
    expect(incompleteInventory.losses).toEqual([]);
    expect(incompleteInventory.correlation.missing[0]?.status).toBe('unknown');
  });

  it('rejects duplicate identities and incomplete snapshot parsing', () => {
    const duplicate = snapshot(
      outline([
        block(
          'block-1',
          [],
          [
            { id: 'row-1', line: 22 },
            { id: 'row-1', line: 23 },
          ],
        ),
      ]),
    );
    expect(() => detectGherkinOutlineTagIntersectionLoss(input(duplicate, duplicate))).toThrow(
      /Invalid/,
    );
    const incomplete = { ...snapshot(outline([])), complete: false };
    expect(detectGherkinOutlineTagIntersectionLoss(input(incomplete, incomplete)).status).toBe(
      'inconclusive',
    );
  });
});
