import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  detectAriaDialogTitleRetarget,
  type AriaDialogTitleDocument,
  type AriaDialogTitleNode,
  type AriaDialogTitleRevision,
} from '../src/aria-dialog-title-retarget.js';

const loc = (path: string, line: number) => ({ path, line });
function revision(
  options: {
    firstRef?: string;
    firstName?: 'explicit_title_only' | 'mixed_or_shared';
    complete?: boolean;
    dynamic?: boolean;
    duplicateAcrossScopes?: boolean;
    rename?: boolean;
  } = {},
): AriaDialogTitleRevision {
  const firstRef = options.firstRef ?? 'title-a';
  const renamed = options.rename === true;
  const nodes: AriaDialogTitleNode[] = [
    {
      location: loc('src/dialogs.tsx', 10),
      treeScope: 'root',
      sourceId: 'dialog-a',
      ariaLabelledby: firstRef,
    },
    {
      location: loc('src/dialogs.tsx', 20),
      treeScope: 'root',
      sourceId: 'dialog-b',
      ariaLabelledby: 'title-b',
    },
    {
      location: loc('src/dialogs.tsx', 11),
      treeScope: 'root',
      sourceId: 'title-a',
      id: renamed ? 'title-a-renamed' : 'title-a',
    },
    { location: loc('src/dialogs.tsx', 21), treeScope: 'root', sourceId: 'title-b', id: 'title-b' },
    ...(options.duplicateAcrossScopes
      ? [
          {
            location: loc('src/dialogs.tsx', 31),
            treeScope: 'shadow',
            sourceId: 'shadow-title',
            id: 'title-b',
          },
        ]
      : []),
  ];
  const documents: AriaDialogTitleDocument[] = [
    {
      id: 'page',
      complete: options.complete ?? true,
      dynamicContent: options.dynamic ?? false,
      nodes,
    },
  ];
  return {
    documents,
    dialogs: [
      {
        dialogId: 'dialog-a',
        document: 'page',
        treeScope: 'root',
        location: loc('src/dialogs.tsx', 10),
        ariaLabelledby: firstRef,
        nameSource: options.firstName ?? 'explicit_title_only',
      },
      {
        dialogId: 'dialog-b',
        document: 'page',
        treeScope: 'root',
        location: loc('src/dialogs.tsx', 20),
        ariaLabelledby: 'title-b',
        nameSource: 'explicit_title_only',
      },
    ],
    titles: [
      {
        titleId: 'title-a',
        document: 'page',
        treeScope: 'root',
        id: renamed ? 'title-a-renamed' : 'title-a',
        ownerDialogId: 'dialog-a',
        location: loc('src/dialogs.tsx', 11),
        text: 'nonempty',
      },
      {
        titleId: 'title-b',
        document: 'page',
        treeScope: 'root',
        id: 'title-b',
        ownerDialogId: 'dialog-b',
        location: loc('src/dialogs.tsx', 21),
        text: 'nonempty',
      },
      ...(options.duplicateAcrossScopes
        ? [
            {
              titleId: 'shadow-title',
              document: 'page',
              treeScope: 'shadow',
              id: 'title-b',
              ownerDialogId: 'dialog-b',
              location: loc('src/dialogs.tsx', 31),
              text: 'nonempty' as const,
            },
          ]
        : []),
    ],
  };
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/aria-dialog-title-retarget-v1.json', import.meta.url),
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: {
    id: string;
    before: Record<string, unknown>;
    after: Record<string, unknown>;
    expected: 'finding' | 'clean' | string;
  }[];
};

describe('ARIA dialog title retarget', () => {
  it('detects a swapped title reference while the original title remains', () => {
    const result = detectAriaDialogTitleRetarget({
      before: revision(),
      after: revision({ firstRef: 'title-b' }),
    });
    expect(result.validatorVersion).toBe('1.0.0');
    expect(result.findings).toMatchObject([
      {
        status: 'title_retargeted',
        dialogId: 'dialog-a',
        beforeTitleId: 'title-a',
        afterTitleId: 'title-b',
      },
    ]);
    expect(result.findings[0]?.evidence).toEqual({ source: 'static_tool', tier: 0 });
  });

  it('scores the versioned examples including equal visible text, scoped duplicate IDs, shared names and a coordinated rename', () => {
    expect(corpus.version).toBe(1);
    const cases = [
      {
        id: 'swapped-title-reference',
        before: revision(),
        after: revision({ firstRef: 'title-b' }),
        expected: 'finding',
      },
      {
        id: 'equal-visible-text-still-retargeted',
        before: revision(),
        after: revision({ firstRef: 'title-b' }),
        expected: 'finding',
      },
      {
        id: 'repeated-id-in-distinct-scope',
        before: revision({ duplicateAcrossScopes: true }),
        after: revision({ firstRef: 'title-b', duplicateAcrossScopes: true }),
        expected: 'finding',
      },
      {
        id: 'shared-name-source',
        before: revision(),
        after: revision({ firstRef: 'title-b', firstName: 'mixed_or_shared' }),
        expected: 'mixed_or_shared_name',
      },
      {
        id: 'coordinated-title-rename',
        before: revision(),
        after: revision({ firstRef: 'title-a-renamed', rename: true }),
        expected: 'clean',
      },
    ];
    expect(corpus.cases.map(({ id }) => id)).toEqual(cases.map(({ id }) => id));
    let tp = 0,
      fp = 0,
      fn = 0;
    for (const item of cases) {
      const expected = corpus.cases.find((entry) => entry.id === item.id)?.expected;
      expect(expected).toBe(item.expected);
      const result = detectAriaDialogTitleRetarget({ before: item.before, after: item.after });
      const positive = result.findings.length > 0;
      if (expected === 'finding') {
        if (positive) tp++;
        else fn++;
      } else if (positive) fp++;
      if (typeof expected === 'string' && !['finding', 'clean'].includes(expected))
        expect(
          result.uncertainties.some(({ reason }) => reason === expected),
          item.id,
        ).toBe(true);
    }
    expect({ tp, fp, fn, precision: tp / (tp + fp), recall: tp / (tp + fn) }).toEqual({
      tp: 3,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps dynamic and incomplete documents uncertain', () => {
    for (const after of [
      revision({ firstRef: 'title-b', dynamic: true }),
      revision({ firstRef: 'title-b', complete: false }),
    ]) {
      const result = detectAriaDialogTitleRetarget({ before: revision(), after });
      expect(result.findings).toEqual([]);
      expect(result.uncertainties[0]?.reason).toMatch(/dynamic_document|incomplete_document/);
    }
  });
});
