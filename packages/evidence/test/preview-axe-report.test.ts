import { describe, expect, it } from 'vitest';
import { readPreviewAxeReport } from '../src/preview-axe-report.js';

const scope = { installationId: 3, repositoryId: 8, headSha: 'a'.repeat(40) };
const preview = { scope, target: 'checkout-preview' };
const head = { scope, complete: true };
const mapping = (
  group: 'violations' | 'passes' | 'incomplete' | 'inapplicable',
  rule: string,
  nodeIndex: number,
  target = preview.target,
) => ({ group, rule, nodeIndex, target });
const read = (
  report: unknown,
  maps = [mapping('violations', 'color-contrast', 0)],
  admitted = preview,
  binding = head,
) =>
  readPreviewAxeReport(new TextEncoder().encode(JSON.stringify(report)), admitted, binding, maps);

describe('offline preview axe report reader', () => {
  it('projects repeated rules by independently mapped node identity and strips report content', () => {
    const result = read(
      {
        violations: [
          {
            id: 'color-contrast',
            help: 'private explanation',
            nodes: [
              { html: '<secret>', target: ['#secret'], failureSummary: 'private' },
              { html: '<other>', target: ['#other'] },
            ],
          },
        ],
        passes: [{ id: 'aria-label', nodes: [{ target: ['#ok'], html: '<button>' }] }],
      },
      [
        mapping('violations', 'color-contrast', 0),
        mapping('violations', 'color-contrast', 1, 'other-preview'),
        mapping('passes', 'aria-label', 0),
      ],
    );
    expect(result.outcomes).toEqual([
      { rule: 'color-contrast', target: 'checkout-preview', outcome: 'failed', reason: null },
      {
        rule: 'color-contrast',
        target: null,
        outcome: 'inconclusive',
        reason: 'unresolved-target',
      },
      { rule: 'aria-label', target: 'checkout-preview', outcome: 'passed', reason: null },
    ]);
    expect(result.evidence).toHaveLength(2);
    expect(JSON.stringify(result)).not.toMatch(/secret|private|#ok|button/);
  });
  it('keeps unmapped, conflicting, incomplete and inapplicable results uncertain', () => {
    const result = read(
      {
        violations: [{ id: 'x', nodes: [{}, {}] }],
        incomplete: [{ id: 'y', nodes: [{}] }],
        inapplicable: [{ id: 'z', nodes: [{}] }],
      },
      [
        mapping('violations', 'x', 1),
        mapping('violations', 'x', 1, 'other-preview'),
        mapping('incomplete', 'y', 0),
        mapping('inapplicable', 'z', 0),
      ],
      preview,
      { scope, complete: false },
    );
    expect(result.complete).toBe(false);
    expect(result.outcomes.map((item) => item.reason)).toEqual([
      'unmapped',
      'conflicting-mapping',
      null,
      null,
    ]);
    expect(result.outcomes.slice(2).map((item) => item.outcome)).toEqual([
      'inconclusive',
      'inconclusive',
    ]);
    expect(result.evidence).toHaveLength(0);
  });
  it('rejects absent or mismatched target admission without echoing input', () => {
    expect(() =>
      read({ violations: [{ id: 'x', nodes: [{}] }] }, [mapping('violations', 'x', 0)], {
        scope,
        target: '',
      }),
    ).toThrow('invalid axe report input');
    expect(() =>
      read({ violations: [{ id: 'x', nodes: [{}] }] }, [mapping('violations', 'x', 0)], preview, {
        scope: { ...scope, headSha: 'b'.repeat(40) },
        complete: true,
      }),
    ).toThrow('invalid axe report input');
    expect(() =>
      read(
        { violations: [{ id: 'x', nodes: [{}] }] },
        [mapping('violations', 'x', 0, 'private-url')],
        preview,
      ),
    ).not.toThrow();
  });
  it('bounds bytes and rejects malformed or oversized report structures safely', () => {
    const big = new Uint8Array(2_000_001);
    expect(() => readPreviewAxeReport(big, preview, head, [])).toThrow('invalid axe report input');
    expect(() =>
      readPreviewAxeReport(new TextEncoder().encode('{"violations":'), preview, head, []),
    ).toThrow('invalid axe report input');
    expect(() => read({ violations: [{ id: 'x', nodes: new Array(2001).fill({}) }] }, [])).toThrow(
      'invalid axe report input',
    );
  });
  it('accepts a clean complete report with no findings', () => {
    expect(read({ violations: [], passes: [], incomplete: [], inapplicable: [] }, [])).toEqual({
      complete: true,
      outcomes: [],
      evidence: [],
    });
  });
});
