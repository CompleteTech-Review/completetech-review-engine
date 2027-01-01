import { describe, expect, it } from 'vitest';
import {
  ARIA_ERROR_TARGET_RETARGET_MAX_OWNERS_PER_TARGET,
  ARIA_ERROR_TARGET_RETARGET_VERSION,
  inspectAriaErrorTargetRetargets,
  type AriaErrorTargetRetargetDocument,
  type AriaErrorTargetRetargetNode,
} from '../src/aria-error-target-retarget.js';

const node = (
  path: string,
  line: number,
  extra: Omit<AriaErrorTargetRetargetNode, 'location'>,
  column?: number,
): AriaErrorTargetRetargetNode => ({
  location: column === undefined ? { path, line } : { path, line, column },
  ...extra,
});

const doc = (
  id: string,
  nodes: readonly AriaErrorTargetRetargetNode[],
  extra: Partial<Pick<AriaErrorTargetRetargetDocument, 'complete' | 'dynamicContent'>> = {},
): AriaErrorTargetRetargetDocument => ({
  id,
  complete: true,
  dynamicContent: false,
  nodes,
  ...extra,
});

describe('ARIA error target retarget inspection', () => {
  it('reports newly mismatched owners when sibling fields swap error target IDs', () => {
    const before = {
      documents: [
        doc('checkout', [
          node('src/form.tsx', 10, {
            treeScope: 'document',
            controlId: 'email',
            ariaInvalid: 'true',
            ariaErrormessage: 'email-err',
          }),
          node('src/form.tsx', 11, {
            treeScope: 'document',
            id: 'email-err',
            targetId: 'email-msg',
            ownerControlIds: ['email'],
          }),
          node('src/form.tsx', 20, {
            treeScope: 'document',
            controlId: 'phone',
            ariaInvalid: 'true',
            ariaErrormessage: 'phone-err',
          }),
          node('src/form.tsx', 21, {
            treeScope: 'document',
            id: 'phone-err',
            targetId: 'phone-msg',
            ownerControlIds: ['phone'],
          }),
        ]),
      ],
    };
    const after = {
      documents: [
        doc('checkout', [
          node('src/form.tsx', 10, {
            treeScope: 'document',
            controlId: 'email',
            ariaInvalid: 'true',
            ariaErrormessage: 'email-err',
          }),
          node(
            'src/form.tsx',
            11,
            {
              treeScope: 'document',
              id: 'phone-err',
              targetId: 'email-msg',
              ownerControlIds: ['email'],
            },
            3,
          ),
          node('src/form.tsx', 20, {
            treeScope: 'document',
            controlId: 'phone',
            ariaInvalid: 'true',
            ariaErrormessage: 'phone-err',
          }),
          node(
            'src/form.tsx',
            21,
            {
              treeScope: 'document',
              id: 'email-err',
              targetId: 'phone-msg',
              ownerControlIds: ['phone'],
            },
            5,
          ),
        ]),
      ],
    };

    const result = inspectAriaErrorTargetRetargets({ before, after });
    expect(result.validatorVersion).toBe(ARIA_ERROR_TARGET_RETARGET_VERSION);
    expect(result.uncertainties).toEqual([]);
    expect(result.findings).toEqual([
      {
        rule: 'aria/errormessage-owner-retarget',
        status: 'newly_mismatched_owner',
        controlId: 'email',
        document: 'checkout',
        treeScope: 'document',
        controlLocation: { path: 'src/form.tsx', line: 10 },
        token: 'email-err',
        targetId: 'phone-msg',
        targetLocation: { path: 'src/form.tsx', line: 21, column: 5 },
        ownerControlIds: ['phone'],
        before: {
          document: 'checkout',
          treeScope: 'document',
          token: 'email-err',
          targetId: 'email-msg',
          controlLocation: { path: 'src/form.tsx', line: 10 },
          targetLocation: { path: 'src/form.tsx', line: 11 },
          ownerControlIds: ['email'],
        },
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        rule: 'aria/errormessage-owner-retarget',
        status: 'newly_mismatched_owner',
        controlId: 'phone',
        document: 'checkout',
        treeScope: 'document',
        controlLocation: { path: 'src/form.tsx', line: 20 },
        token: 'phone-err',
        targetId: 'email-msg',
        targetLocation: { path: 'src/form.tsx', line: 11, column: 3 },
        ownerControlIds: ['email'],
        before: {
          document: 'checkout',
          treeScope: 'document',
          token: 'phone-err',
          targetId: 'phone-msg',
          controlLocation: { path: 'src/form.tsx', line: 20 },
          targetLocation: { path: 'src/form.tsx', line: 21 },
          ownerControlIds: ['phone'],
        },
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('allows consistent ID renames that preserve stable control, target and owner identities', () => {
    const result = inspectAriaErrorTargetRetargets({
      before: {
        documents: [
          doc('profile', [
            node('src/profile.tsx', 4, {
              treeScope: 'root',
              controlId: 'display-name',
              ariaInvalid: 'grammar',
              ariaErrormessage: 'name-err',
            }),
            node('src/profile.tsx', 5, {
              treeScope: 'root',
              id: 'name-err',
              targetId: 'name-msg',
              ownerControlIds: ['display-name'],
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('profile', [
            node('src/profile.tsx', 8, {
              treeScope: 'root',
              controlId: 'display-name',
              ariaInvalid: 'spelling',
              ariaErrormessage: 'profile-display-name-error',
            }),
            node('src/profile.tsx', 9, {
              treeScope: 'root',
              id: 'profile-display-name-error',
              targetId: 'name-msg',
              ownerControlIds: ['display-name'],
            }),
          ]),
        ],
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.uncertainties).toEqual([]);
  });

  it('supports shared messages with several declared owners and flags only undeclared retargets', () => {
    const result = inspectAriaErrorTargetRetargets({
      before: {
        documents: [
          doc('address', [
            node('src/address.tsx', 1, {
              treeScope: 'root',
              controlId: 'street',
              ariaInvalid: 'true',
              ariaErrormessage: 'shared-err',
            }),
            node('src/address.tsx', 2, {
              treeScope: 'root',
              controlId: 'city',
              ariaInvalid: 'true',
              ariaErrormessage: 'shared-err',
            }),
            node('src/address.tsx', 3, {
              treeScope: 'root',
              id: 'shared-err',
              targetId: 'shared-msg',
              ownerControlIds: ['street', 'city'],
            }),
            node('src/address.tsx', 4, {
              treeScope: 'root',
              controlId: 'postal',
              ariaInvalid: 'true',
              ariaErrormessage: 'postal-err',
            }),
            node('src/address.tsx', 5, {
              treeScope: 'root',
              id: 'postal-err',
              targetId: 'postal-msg',
              ownerControlIds: ['postal'],
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('address', [
            node('src/address.tsx', 1, {
              treeScope: 'root',
              controlId: 'street',
              ariaInvalid: 'true',
              ariaErrormessage: 'shared-err',
            }),
            node('src/address.tsx', 2, {
              treeScope: 'root',
              controlId: 'city',
              ariaInvalid: 'true',
              ariaErrormessage: 'shared-err',
            }),
            node('src/address.tsx', 3, {
              treeScope: 'root',
              id: 'shared-err',
              targetId: 'shared-msg',
              ownerControlIds: ['street', 'city'],
            }),
            node('src/address.tsx', 4, {
              treeScope: 'root',
              controlId: 'postal',
              ariaInvalid: 'true',
              ariaErrormessage: 'shared-err',
            }),
            node('src/address.tsx', 5, {
              treeScope: 'root',
              id: 'postal-err',
              targetId: 'postal-msg',
              ownerControlIds: ['postal'],
            }),
          ]),
        ],
      },
    });
    expect(result.uncertainties).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      controlId: 'postal',
      targetId: 'shared-msg',
      ownerControlIds: ['street', 'city'],
    });
  });

  it('omits mismatches that already existed in the before snapshot', () => {
    const snapshot = {
      documents: [
        doc('form', [
          node('src/form.tsx', 1, {
            treeScope: 'root',
            controlId: 'a',
            ariaInvalid: 'true',
            ariaErrormessage: 'b-err',
          }),
          node('src/form.tsx', 2, {
            treeScope: 'root',
            id: 'b-err',
            targetId: 'b-msg',
            ownerControlIds: ['b'],
          }),
        ]),
      ],
    };
    const result = inspectAriaErrorTargetRetargets({ before: snapshot, after: snapshot });
    expect(result.findings).toEqual([]);
    expect(result.uncertainties).toEqual([]);
  });

  it('reports duplicate IDs, missing targets and unknown validity as uncertainties instead of retargets', () => {
    const before = {
      documents: [
        doc('form', [
          node('src/form.tsx', 1, {
            treeScope: 'root',
            controlId: 'dup',
            ariaInvalid: 'true',
            ariaErrormessage: 'dup-err',
          }),
          node('src/form.tsx', 2, {
            treeScope: 'root',
            id: 'dup-err',
            targetId: 'dup-msg-1',
            ownerControlIds: ['dup'],
          }),
          node('src/form.tsx', 3, {
            treeScope: 'root',
            controlId: 'miss',
            ariaInvalid: 'true',
            ariaErrormessage: 'miss-err',
          }),
          node('src/form.tsx', 4, {
            treeScope: 'root',
            id: 'miss-err',
            targetId: 'miss-msg',
            ownerControlIds: ['miss'],
          }),
          node('src/form.tsx', 5, {
            treeScope: 'root',
            controlId: 'unk',
            ariaInvalid: 'true',
            ariaErrormessage: 'unk-err',
          }),
          node('src/form.tsx', 6, {
            treeScope: 'root',
            id: 'unk-err',
            targetId: 'unk-msg',
            ownerControlIds: ['unk'],
          }),
        ]),
      ],
    };
    const after = {
      documents: [
        doc('form', [
          node('src/form.tsx', 1, {
            treeScope: 'root',
            controlId: 'dup',
            ariaInvalid: 'true',
            ariaErrormessage: 'dup-err',
          }),
          node('src/form.tsx', 2, {
            treeScope: 'root',
            id: 'dup-err',
            targetId: 'dup-msg-1',
            ownerControlIds: ['other'],
          }),
          node('src/form.tsx', 7, {
            treeScope: 'root',
            id: 'dup-err',
            targetId: 'dup-msg-2',
            ownerControlIds: ['other'],
          }),
          node('src/form.tsx', 3, {
            treeScope: 'root',
            controlId: 'miss',
            ariaInvalid: 'true',
            ariaErrormessage: 'gone-err',
          }),
          node('src/form.tsx', 5, {
            treeScope: 'root',
            controlId: 'unk',
            ariaInvalid: 'maybe',
            ariaErrormessage: 'unk-err',
          }),
          node('src/form.tsx', 6, {
            treeScope: 'root',
            id: 'unk-err',
            targetId: 'unk-msg',
            ownerControlIds: ['other'],
          }),
        ]),
      ],
    };
    const result = inspectAriaErrorTargetRetargets({ before, after });
    expect(result.findings).toEqual([]);
    expect(result.uncertainties.map(({ controlId, reason }) => [controlId, reason])).toEqual([
      ['dup', 'duplicate_target'],
      ['miss', 'missing_target'],
      ['unk', 'unknown_validity'],
    ]);
  });

  it('keeps dynamic content and incomplete documents inconclusive', () => {
    const baseDoc = (extra: Partial<AriaErrorTargetRetargetDocument>) =>
      doc(
        'form',
        [
          node('src/form.tsx', 1, {
            treeScope: 'root',
            controlId: 'email',
            ariaInvalid: 'true',
            ariaErrormessage: 'err',
          }),
          node('src/form.tsx', 2, {
            treeScope: 'root',
            id: 'err',
            targetId: 'msg',
            ownerControlIds: ['phone'],
          }),
        ],
        extra,
      );
    const cleanBefore = {
      documents: [
        doc('form', [
          node('src/form.tsx', 1, {
            treeScope: 'root',
            controlId: 'email',
            ariaInvalid: 'true',
            ariaErrormessage: 'err',
          }),
          node('src/form.tsx', 2, {
            treeScope: 'root',
            id: 'err',
            targetId: 'msg',
            ownerControlIds: ['email'],
          }),
        ]),
      ],
    };

    const dynamicAfter = inspectAriaErrorTargetRetargets({
      before: cleanBefore,
      after: { documents: [baseDoc({ dynamicContent: true })] },
    });
    expect(dynamicAfter.findings).toEqual([]);
    expect(dynamicAfter.uncertainties).toEqual([
      expect.objectContaining({ controlId: 'email', reason: 'dynamic_content' }),
    ]);

    const incompleteAfter = inspectAriaErrorTargetRetargets({
      before: cleanBefore,
      after: { documents: [baseDoc({ complete: false })] },
    });
    expect(incompleteAfter.findings).toEqual([]);
    expect(incompleteAfter.uncertainties).toEqual([
      expect.objectContaining({ controlId: 'email', reason: 'incomplete_document' }),
    ]);

    const dynamicBefore = inspectAriaErrorTargetRetargets({
      before: { documents: [baseDoc({ dynamicContent: true })] },
      after: { documents: [baseDoc({})] },
    });
    expect(dynamicBefore.findings).toEqual([]);
    expect(dynamicBefore.uncertainties).toEqual([
      expect.objectContaining({ controlId: 'email', reason: 'dynamic_content' }),
    ]);
  });

  it('ignores controls no longer marked invalid', () => {
    const result = inspectAriaErrorTargetRetargets({
      before: {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'root',
              controlId: 'email',
              ariaInvalid: 'true',
              ariaErrormessage: 'email-err',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'email-err',
              targetId: 'email-msg',
              ownerControlIds: ['email'],
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'root',
              controlId: 'email',
              ariaInvalid: 'false',
              ariaErrormessage: 'phone-err',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'phone-err',
              targetId: 'phone-msg',
              ownerControlIds: ['phone'],
            }),
          ]),
        ],
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.uncertainties).toEqual([]);
  });

  it('resolves IDs strictly within the same document and tree scope', () => {
    const result = inspectAriaErrorTargetRetargets({
      before: {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'shadow',
              controlId: 'email',
              ariaInvalid: 'true',
              ariaErrormessage: 'err',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'shadow',
              id: 'err',
              targetId: 'shadow-msg',
              ownerControlIds: ['email'],
            }),
            node('src/form.tsx', 3, {
              treeScope: 'document',
              id: 'err',
              targetId: 'doc-msg',
              ownerControlIds: ['other'],
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'shadow',
              controlId: 'email',
              ariaInvalid: 'true',
              ariaErrormessage: 'err',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'shadow',
              id: 'err',
              targetId: 'shadow-msg',
              ownerControlIds: ['email'],
            }),
            node('src/form.tsx', 3, {
              treeScope: 'document',
              id: 'err',
              targetId: 'doc-msg',
              ownerControlIds: ['other'],
            }),
          ]),
        ],
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.uncertainties).toEqual([]);
  });

  it('reports uncertainty when baseline control is absent or unresolved', () => {
    const result = inspectAriaErrorTargetRetargets({
      before: {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'root',
              controlId: 'unresolved',
              ariaInvalid: 'false',
              ariaErrormessage: 'err',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'err',
              targetId: 'msg',
              ownerControlIds: ['other'],
            }),
          ]),
        ],
      },
      after: {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'root',
              controlId: 'unresolved',
              ariaInvalid: 'true',
              ariaErrormessage: 'err',
            }),
            node('src/form.tsx', 3, {
              treeScope: 'root',
              controlId: 'added',
              ariaInvalid: 'true',
              ariaErrormessage: 'err',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'err',
              targetId: 'msg',
              ownerControlIds: ['other'],
            }),
          ]),
        ],
      },
    });
    expect(result.findings).toEqual([]);
    expect(result.uncertainties.map(({ controlId, reason }) => [controlId, reason])).toEqual([
      ['unresolved', 'baseline_unresolved'],
      ['added', 'missing_baseline'],
    ]);
  });

  it('requires explicit stable control, target and owner identities and rejects malformed input', () => {
    const validAfter = {
      documents: [
        doc('form', [
          node('src/form.tsx', 1, {
            treeScope: 'root',
            controlId: 'email',
            ariaInvalid: 'true',
            ariaErrormessage: 'err',
          }),
          node('src/form.tsx', 2, {
            treeScope: 'root',
            id: 'err',
            targetId: 'msg',
            ownerControlIds: ['email'],
          }),
        ]),
      ],
    };

    const invalidSnapshots = [
      // Missing controlId on referencing control
      {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'root',
              ariaInvalid: 'true',
              ariaErrormessage: 'err',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'err',
              targetId: 'msg',
              ownerControlIds: ['email'],
            }),
          ]),
        ],
      },
      // Missing targetId on node with id
      {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'root',
              controlId: 'email',
              ariaInvalid: 'true',
              ariaErrormessage: 'err',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'err',
              ownerControlIds: ['email'],
            }),
          ]),
        ],
      },
      // Missing ownerControlIds on node with id
      {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'root',
              controlId: 'email',
              ariaInvalid: 'true',
              ariaErrormessage: 'err',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'err',
              targetId: 'msg',
            }),
          ]),
        ],
      },
      // Empty ownerControlIds
      {
        documents: [
          doc('form', [
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'err',
              targetId: 'msg',
              ownerControlIds: [],
            }),
          ]),
        ],
      },
      // Duplicate ownerControlIds
      {
        documents: [
          doc('form', [
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'err',
              targetId: 'msg',
              ownerControlIds: ['email', 'email'],
            }),
          ]),
        ],
      },
      // Duplicate controlId within snapshot
      {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'root',
              controlId: 'same',
              ariaInvalid: 'true',
              ariaErrormessage: 'err',
            }),
            node('src/form.tsx', 2, {
              treeScope: 'root',
              controlId: 'same',
              ariaInvalid: 'true',
              ariaErrormessage: 'err',
            }),
          ]),
        ],
      },
      // Duplicate targetId within snapshot
      {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'root',
              id: 'a',
              targetId: 'dup-target',
              ownerControlIds: ['email'],
            }),
            node('src/form.tsx', 2, {
              treeScope: 'root',
              id: 'b',
              targetId: 'dup-target',
              ownerControlIds: ['email'],
            }),
          ]),
        ],
      },
      // Exceeds max owners per target
      {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'root',
              id: 'a',
              targetId: 'too-many',
              ownerControlIds: Array.from(
                { length: ARIA_ERROR_TARGET_RETARGET_MAX_OWNERS_PER_TARGET + 1 },
                (_, i) => `owner-${i}`,
              ),
            }),
          ]),
        ],
      },
      // Control character in identity
      {
        documents: [
          doc('form', [
            node('src/form.tsx', 1, {
              treeScope: 'root',
              controlId: 'bad\nid',
              ariaInvalid: 'true',
              ariaErrormessage: 'err',
            }),
          ]),
        ],
      },
    ];

    for (const bad of invalidSnapshots) {
      expect(() => inspectAriaErrorTargetRetargets({ before: bad, after: validAfter })).toThrow(
        'invalid normalized input',
      );
      expect(() => inspectAriaErrorTargetRetargets({ before: validAfter, after: bad })).toThrow(
        'invalid normalized input',
      );
    }
  });

  it('clones returned locations and owner lists so caller mutations do not affect results', () => {
    const beforeOwners = ['email'];
    const afterOwners = ['phone'];
    const beforeLocation = { path: 'src/form.tsx', line: 10 };
    const afterLocation = { path: 'src/form.tsx', line: 11 };
    const result = inspectAriaErrorTargetRetargets({
      before: {
        documents: [
          doc('form', [
            {
              location: beforeLocation,
              treeScope: 'root',
              controlId: 'email',
              ariaInvalid: 'true',
              ariaErrormessage: 'err',
            },
            {
              location: { path: 'src/form.tsx', line: 12 },
              treeScope: 'root',
              id: 'err',
              targetId: 'msg',
              ownerControlIds: beforeOwners,
            },
          ]),
        ],
      },
      after: {
        documents: [
          doc('form', [
            {
              location: afterLocation,
              treeScope: 'root',
              controlId: 'email',
              ariaInvalid: 'true',
              ariaErrormessage: 'err',
            },
            {
              location: { path: 'src/form.tsx', line: 13 },
              treeScope: 'root',
              id: 'err',
              targetId: 'msg',
              ownerControlIds: afterOwners,
            },
          ]),
        ],
      },
    });
    beforeOwners.push('mutated');
    afterOwners.push('mutated');
    beforeLocation.line = 999;
    afterLocation.line = 999;
    expect(result.findings[0]?.controlLocation.line).toBe(11);
    expect(result.findings[0]?.ownerControlIds).toEqual(['phone']);
    expect(result.findings[0]?.before.controlLocation.line).toBe(10);
    expect(result.findings[0]?.before.ownerControlIds).toEqual(['email']);
  });
});
