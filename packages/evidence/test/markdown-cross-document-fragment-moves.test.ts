import { describe, expect, it } from 'vitest';
import { validateMarkdownCrossDocumentFragmentMoves as run } from '../src/markdown-cross-document-fragment-moves.js';

const prev = {
  files: [
    { path: 'docs/old.md', anchors: ['shared', 'compat'] },
    { path: 'docs/unrelated.md', anchors: ['shared'] },
    { path: 'docs/ref.md', anchors: [] },
  ],
  sections: [{ sectionId: 'moved-section', path: 'docs/old.md', anchor: 'shared', line: 42 }],
};
const current = {
  files: [
    { path: 'docs/old.md', anchors: ['shared', 'compat'] },
    { path: 'docs/new place.md', anchors: ['renamed-section'] },
    { path: 'docs/unrelated.md', anchors: ['shared'] },
    { path: 'docs/ref.md', anchors: [] },
  ],
  sections: [
    { sectionId: 'moved-section', path: 'docs/new place.md', anchor: 'renamed-section', line: 9 },
  ],
};
const link = (destination: string, line = 17) => ({
  occurrenceId: 'incoming-1',
  sourcePath: 'docs/ref.md',
  line,
  destination,
});

describe('cross-document Markdown fragment moves', () => {
  it('suggests the verified destination across a file split and simultaneous slug change', () => {
    expect(run({ previous: prev, current, links: [link('old.md#shared')] }).diagnostics).toEqual([
      {
        status: 'suggested',
        occurrenceId: 'incoming-1',
        oldSectionPath: 'docs/old.md',
        oldSectionLine: 42,
        referringSourcePath: 'docs/ref.md',
        referringLine: 17,
        suggestedDestination: 'new%20place.md#renamed-section',
      },
    ]);
  });

  it('uses the confirmed section identity when unrelated documents have identical slugs', () => {
    const result = run({ previous: prev, current, links: [link('unrelated.md#shared')] });
    expect(result.diagnostics).toEqual([]);
  });

  it('recognizes an old compatibility anchor and keeps its source location separate', () => {
    const result = run({ previous: prev, current, links: [link('old.md#shared', 88)] });
    expect(result.diagnostics[0]).toMatchObject({
      status: 'suggested',
      oldSectionPath: 'docs/old.md',
      oldSectionLine: 42,
      referringSourcePath: 'docs/ref.md',
      referringLine: 88,
    });
  });

  it('does not diagnose a link already updated to the new path and anchor', () => {
    expect(
      run({ previous: prev, current, links: [link('new%20place.md#renamed-section')] }).diagnostics,
    ).toEqual([]);
  });

  it('leaves a suggestion unresolved if either renderer anchor inventory is unavailable', () => {
    const oldUnknown = {
      ...prev,
      files: prev.files.map(({ path, anchors }) =>
        path === 'docs/old.md' ? { path } : { path, anchors },
      ),
    };
    const newUnknown = {
      ...current,
      files: current.files.map(({ path, anchors }) =>
        path === 'docs/new place.md' ? { path } : { path, anchors },
      ),
    };
    for (const [snapshot, reason] of [
      [oldUnknown, 'unavailable-old-anchors'],
      [newUnknown, 'unavailable-current-anchors'],
    ] as const) {
      const result = run({
        previous: snapshot === oldUnknown ? oldUnknown : prev,
        current: snapshot === newUnknown ? newUnknown : current,
        links: [link('old.md#shared')],
      });
      expect(result.diagnostics[0]).toMatchObject({ status: 'unresolved', reason });
    }
  });

  it('requires a unique old section target and emits deterministic static evidence', () => {
    const ambiguous = {
      ...prev,
      sections: [
        ...prev.sections,
        { sectionId: 'other', path: 'docs/old.md', anchor: 'shared', line: 51 },
      ],
    };
    const result = run({ previous: ambiguous, current, links: [link('old.md#shared')] });
    expect(result.diagnostics[0]).toMatchObject({
      status: 'unresolved',
      reason: 'ambiguous-old-section',
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result).toEqual(run({ previous: ambiguous, current, links: [link('old.md#shared')] }));
  });
});
