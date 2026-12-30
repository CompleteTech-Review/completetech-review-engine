import { describe, expect, it } from 'vitest';
import {
  inspectAriaErrorMessageLinks,
  type AriaErrorMessageNode,
} from '../src/aria-error-message-links.js';

const node = (path: string, line: number, extra: Omit<AriaErrorMessageNode, 'location'>) => ({
  location: { path, line },
  ...extra,
});
const document = (
  id: string,
  nodes: readonly AriaErrorMessageNode[],
  extra: Record<string, unknown> = {},
) => ({ id, complete: true, dynamicContent: false, nodes, ...extra });

describe('ARIA error message link inspection', () => {
  it('resolves one explicit error message ID only for invalid controls', () => {
    const result = inspectAriaErrorMessageLinks({
      documents: [
        document('form', [
          node('src/form.tsx', 4, {
            treeScope: 'main',
            ariaInvalid: 'true',
            ariaErrormessage: 'email-error',
          }),
          node('src/form.tsx', 8, {
            treeScope: 'main',
            ariaInvalid: 'false',
            ariaErrormessage: 'email-error',
          }),
          node('src/form.tsx', 12, { treeScope: 'main', id: 'email-error' }),
        ]),
      ],
    });
    expect(result.results).toEqual([
      expect.objectContaining({
        attribute: 'aria-errormessage',
        token: 'email-error',
        validity: 'invalid',
        status: 'resolved',
      }),
      expect.objectContaining({
        token: 'email-error',
        validity: 'valid',
        status: 'not-invalid',
      }),
    ]);
    expect(result.observations).toEqual([]);
  });

  it('isolates equal IDs across tree scopes and reports duplicate target IDs', () => {
    const result = inspectAriaErrorMessageLinks({
      documents: [
        document('scopes', [
          node('src/form.tsx', 1, {
            treeScope: 'shadow',
            ariaInvalid: 'true',
            ariaErrormessage: 'problem',
          }),
          node('src/form.tsx', 2, { treeScope: 'document', id: 'problem' }),
          node('src/form.tsx', 3, { treeScope: 'shadow', id: 'problem' }),
          node('src/form.tsx', 4, {
            treeScope: 'document',
            ariaInvalid: 'grammar',
            ariaErrormessage: 'duplicate',
          }),
          node('src/form.tsx', 5, { treeScope: 'document', id: 'duplicate' }),
          node('src/form.tsx', 6, { treeScope: 'document', id: 'duplicate' }),
        ]),
      ],
    });
    expect(result.results.map(({ status }) => status)).toEqual(['resolved', 'duplicate']);
    expect(result.observations).toEqual([
      { rule: 'aria/errormessage-target', location: { path: 'src/form.tsx', line: 4 } },
    ]);
  });

  it('keeps missing targets unknown for incomplete and dynamic inventories', () => {
    const result = inspectAriaErrorMessageLinks({
      documents: [
        document(
          'partial',
          [
            node('src/a.tsx', 1, {
              treeScope: 'root',
              ariaInvalid: 'true',
              ariaErrormessage: 'later',
            }),
          ],
          { complete: false },
        ),
        document(
          'dynamic',
          [
            node('src/b.tsx', 2, {
              treeScope: 'root',
              ariaInvalid: 'true',
              ariaErrormessage: 'later',
            }),
          ],
          { dynamicContent: true },
        ),
        document('missing', [
          node('src/c.tsx', 3, {
            treeScope: 'root',
            ariaInvalid: 'true',
            ariaErrormessage: 'absent',
          }),
        ]),
      ],
    });
    expect(result.results.map(({ status }) => status)).toEqual(['unknown', 'unknown', 'missing']);
    expect(result.observations).toEqual([
      { rule: 'aria/errormessage-target', location: { path: 'src/c.tsx', line: 3 } },
    ]);
  });

  it('marks absent or unrecognized validity as inconclusive and rejects non-single IDs', () => {
    const result = inspectAriaErrorMessageLinks({
      documents: [
        document('validity', [
          node('src/a.tsx', 1, { treeScope: 'root', ariaErrormessage: 'error' }),
          node('src/a.tsx', 2, {
            treeScope: 'root',
            ariaInvalid: 'perhaps',
            ariaErrormessage: 'error',
          }),
        ]),
      ],
    });
    expect(result.results.map(({ validity, status }) => [validity, status])).toEqual([
      ['unknown', 'unknown'],
      ['unknown', 'unknown'],
    ]);
    for (const reference of ['', 'two ids', ' line\nfeed', 'x'.repeat(513)]) {
      expect(() =>
        inspectAriaErrorMessageLinks({
          documents: [
            document('bad', [
              node('src/a.tsx', 1, {
                treeScope: 'root',
                ariaInvalid: 'true',
                ariaErrormessage: reference,
              }),
            ]),
          ],
        }),
      ).toThrow('invalid normalized input');
    }
  });

  it('orders output by supplied documents and nodes and rejects duplicate identities', () => {
    const result = inspectAriaErrorMessageLinks({
      documents: [
        document('z', [
          node('src/z.tsx', 9, {
            treeScope: 'root',
            ariaInvalid: 'true',
            ariaErrormessage: 'missing-z',
          }),
          node('src/a.tsx', 1, {
            treeScope: 'root',
            ariaInvalid: 'true',
            ariaErrormessage: 'missing-a',
          }),
        ]),
      ],
    });
    expect(result.results.map(({ token }) => token)).toEqual(['missing-z', 'missing-a']);
    expect(() =>
      inspectAriaErrorMessageLinks({ documents: [document('same', []), document('same', [])] }),
    ).toThrow('invalid normalized input');
  });
});
