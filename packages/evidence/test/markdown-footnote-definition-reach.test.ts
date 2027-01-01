import { describe, expect, it } from 'vitest';
import {
  MARKDOWN_FOOTNOTE_DEFINITION_REACH_VERSION,
  compareMarkdownFootnoteDefinitionReach,
} from '../src/markdown-footnote-definition-reach.js';

const use = (
  id: string,
  label: string,
  line: number,
  documentPath = 'docs/readme.md',
  owner?: { documentPath: string; label: string },
) => ({
  occurrenceId: id,
  label,
  line,
  documentPath,
  ...(owner ? { owner } : {}),
});
const definition = (label: string, line: number, documentPath = 'docs/readme.md') => ({
  label,
  line,
  documentPath,
});
const snapshot = (
  uses: ReturnType<typeof use>[],
  definitions: ReturnType<typeof definition>[],
  complete = true,
) => ({ complete, uses, definitions });
const compare = (base: ReturnType<typeof snapshot>, head: ReturnType<typeof snapshot>) =>
  compareMarkdownFootnoteDefinitionReach({ base, head });

describe('Markdown footnote definition reachability regressions', () => {
  it('reports a mutually referencing component that becomes unreachable when the last body root is removed', () => {
    const definitions = [definition('a', 10), definition('b', 20)];
    const sharedEdges = [
      use('a-to-b', 'b', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'a' }),
      use('b-to-a', 'a', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'b' }),
    ];
    const result = compare(
      snapshot([use('body-a', 'a', 2), ...sharedEdges], definitions),
      snapshot([...sharedEdges], definitions),
    );
    expect(result).toEqual({
      validatorVersion: MARKDOWN_FOOTNOTE_DEFINITION_REACH_VERSION,
      evidenceLevel: 'static_tool',
      status: 'compared',
      diagnostics: [
        {
          code: 'disconnected-cycle-definition',
          documentPath: 'docs/readme.md',
          label: 'a',
          line: 10,
          incomingCount: 1,
          priorRootOccurrenceId: 'body-a',
          priorWitness: [{ label: 'a', line: 2 }],
        },
        {
          code: 'disconnected-cycle-definition',
          documentPath: 'docs/readme.md',
          label: 'b',
          line: 20,
          incomingCount: 1,
          priorRootOccurrenceId: 'body-a',
          priorWitness: [
            { label: 'a', line: 2 },
            { label: 'b', line: 11 },
          ],
        },
      ],
    });
  });

  it('distinguishes a reachable cycle with a retained second body root from a disconnected component', () => {
    const definitions = [definition('a', 10), definition('b', 20)];
    const sharedEdges = [
      use('a-to-b', 'b', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'a' }),
      use('b-to-a', 'a', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'b' }),
    ];
    const result = compare(
      snapshot([use('body-a', 'a', 2), use('body-b', 'b', 3), ...sharedEdges], definitions),
      snapshot([use('body-b', 'b', 3), ...sharedEdges], definitions),
    );
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('reports disconnected acyclic tails that still have incoming definition references', () => {
    const definitions = [definition('a', 10), definition('b', 20), definition('c', 30)];
    const sharedEdges = [
      use('a-to-b', 'b', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'a' }),
      use('b-to-c', 'c', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'b' }),
    ];
    const result = compare(
      snapshot([use('body-a', 'a', 2), ...sharedEdges], definitions),
      snapshot([...sharedEdges], definitions),
    );
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'disconnected-referenced-definition',
        documentPath: 'docs/readme.md',
        label: 'b',
        line: 20,
        incomingCount: 1,
        priorRootOccurrenceId: 'body-a',
        priorWitness: [
          { label: 'a', line: 2 },
          { label: 'b', line: 11 },
        ],
      },
      {
        code: 'disconnected-referenced-definition',
        documentPath: 'docs/readme.md',
        label: 'c',
        line: 30,
        incomingCount: 1,
        priorRootOccurrenceId: 'body-a',
        priorWitness: [
          { label: 'a', line: 2 },
          { label: 'b', line: 11 },
          { label: 'c', line: 21 },
        ],
      },
    ]);
  });

  it('reports an acyclic tail hanging off a disconnected cycle with distinct diagnostic codes', () => {
    const definitions = [definition('a', 10), definition('b', 20), definition('tail', 30)];
    const sharedEdges = [
      use('a-to-b', 'b', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'a' }),
      use('b-to-a', 'a', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'b' }),
      use('b-to-tail', 'tail', 22, 'docs/readme.md', {
        documentPath: 'docs/readme.md',
        label: 'b',
      }),
    ];
    const result = compare(
      snapshot([use('body-a', 'a', 2), ...sharedEdges], definitions),
      snapshot([...sharedEdges], definitions),
    );
    expect(result.diagnostics.map((item) => [item.label, item.code])).toEqual([
      ['a', 'disconnected-cycle-definition'],
      ['b', 'disconnected-cycle-definition'],
      ['tail', 'disconnected-referenced-definition'],
    ]);
  });

  it('keeps identical labels in different documents isolated', () => {
    const definitions = [
      definition('a', 10, 'docs/one.md'),
      definition('b', 20, 'docs/one.md'),
      definition('a', 10, 'docs/two.md'),
    ];
    const edges = [
      use('one-a-b', 'b', 11, 'docs/one.md', { documentPath: 'docs/one.md', label: 'a' }),
      use('one-b-a', 'a', 21, 'docs/one.md', { documentPath: 'docs/one.md', label: 'b' }),
    ];
    const result = compare(
      snapshot(
        [use('body-one', 'a', 2, 'docs/one.md'), use('body-two', 'a', 2, 'docs/two.md'), ...edges],
        definitions,
      ),
      snapshot([use('body-two', 'a', 2, 'docs/two.md'), ...edges], definitions),
    );
    expect(result.status).toBe('compared');
    expect(result.diagnostics.map((item) => [item.documentPath, item.label])).toEqual([
      ['docs/one.md', 'a'],
      ['docs/one.md', 'b'],
    ]);
  });

  it('ignores ambiguous duplicate definitions in base or head', () => {
    const headDup = compare(
      snapshot(
        [
          use('body-a', 'a', 2),
          use('a-to-b', 'b', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'a' }),
          use('b-to-a', 'a', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'b' }),
        ],
        [definition('a', 10), definition('b', 20)],
      ),
      snapshot(
        [
          use('a-to-b', 'b', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'a' }),
          use('b-to-a', 'a', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'b' }),
        ],
        [definition('a', 10), definition('a', 12), definition('b', 20)],
      ),
    );
    expect(headDup.status).toBe('compared');
    expect(headDup.diagnostics).toEqual([]);

    const baseDup = compare(
      snapshot(
        [
          use('body-a', 'a', 2),
          use('a-to-b', 'b', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'a' }),
          use('b-to-a', 'a', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'b' }),
        ],
        [definition('a', 10), definition('a', 12), definition('b', 20)],
      ),
      snapshot(
        [
          use('a-to-b', 'b', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'a' }),
          use('b-to-a', 'a', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'b' }),
        ],
        [definition('a', 10), definition('b', 20)],
      ),
    );
    expect(baseDup.status).toBe('compared');
    expect(baseDup.diagnostics).toEqual([]);
  });

  it('returns an inconclusive result when either inventory is incomplete', () => {
    const definitions = [definition('a', 10)];
    const selfLoop = [
      use('self', 'a', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'a' }),
    ];
    const base = snapshot([use('body-a', 'a', 2), ...selfLoop], definitions, false);
    const head = snapshot([...selfLoop], definitions, true);
    expect(compare(base, head)).toEqual({
      validatorVersion: MARKDOWN_FOOTNOTE_DEFINITION_REACH_VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics: [],
    });
    expect(compare({ ...base, complete: true }, { ...head, complete: false })).toEqual({
      validatorVersion: MARKDOWN_FOOTNOTE_DEFINITION_REACH_VERSION,
      evidenceLevel: 'static_tool',
      status: 'inconclusive',
      diagnostics: [],
    });
  });

  it('produces deterministic diagnostics regardless of input array order', () => {
    const definitions = [definition('a', 10), definition('b', 20)];
    const baseUses = [
      use('body-b', 'b', 4),
      use('body-a', 'a', 2),
      use('b-to-a', 'a', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'b' }),
      use('a-to-b', 'b', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'a' }),
    ];
    const headUses = [
      use('b-to-a', 'a', 21, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'b' }),
      use('a-to-b', 'b', 11, 'docs/readme.md', { documentPath: 'docs/readme.md', label: 'a' }),
    ];
    const first = compare(snapshot(baseUses, definitions), snapshot(headUses, definitions));
    const second = compare(
      snapshot([...baseUses].reverse(), [...definitions].reverse()),
      snapshot([...headUses].reverse(), [...definitions].reverse()),
    );
    expect(first).toEqual(second);
  });

  it('rejects malformed inputs, duplicate occurrence IDs and invalid owner records', () => {
    expect(() =>
      compare(
        snapshot([use('dup', 'a', 2), use('dup', 'a', 3)], [definition('a', 10)]),
        snapshot([], []),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      compare(
        snapshot(
          [
            use('bad-owner', 'a', 2, 'docs/readme.md', {
              documentPath: '../escape.md',
              label: 'a',
            }),
          ],
          [definition('a', 10)],
        ),
        snapshot([], []),
      ),
    ).toThrow('invalid normalized input');
  });
});
