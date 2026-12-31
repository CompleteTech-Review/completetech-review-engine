/** Offline comparison of complete caller-resolved public callable overload inventories. */
export const RELEASE_OVERLOAD_LOSS_VERSION = '1.0.0';

const MAX_GROUPS = 1000;
const MAX_SIGNATURES = 10000;
const MAX_PACKAGE_NAME_LENGTH = 214;
const MAX_SUBPATH_LENGTH = 512;
const MAX_EXPORTED_NAME_LENGTH = 128;
const MAX_SIGNATURE_IDENTITY_LENGTH = 256;
const PACKAGE_PATTERN = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const SUBPATH_PATTERN =
  /^(?:\.|\.\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*)(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)$/;
const NAME_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/;
const SIGNATURE_IDENTITY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export interface ReleaseOverloadSignature {
  readonly identity: string;
  readonly role: 'overload' | 'implementation';
}

export interface ReleaseCallableDeclarationGroup {
  readonly packageName: string;
  readonly subpath: string;
  readonly exportedName: string;
  readonly callableKind: 'function' | 'constructor';
  readonly extraction: 'resolved' | 'ambiguous';
  readonly declarationsComplete: boolean;
  readonly signatures: readonly ReleaseOverloadSignature[];
}

export interface ReleaseOverloadInventory {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly declarations: readonly ReleaseCallableDeclarationGroup[];
}

export interface CompareReleaseOverloadLossInput {
  readonly base: ReleaseOverloadInventory;
  readonly head: ReleaseOverloadInventory;
}

export type ReleaseOverloadLossDiagnostic =
  | {
      readonly code: 'overload-lost';
      readonly packageName: string;
      readonly subpath: string;
      readonly exportedName: string;
      readonly callableKind: 'function' | 'constructor';
      readonly lostSignatureIdentity: string;
      readonly alternativesRemain: boolean;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'ambiguous-extraction';
      readonly packageName: string;
      readonly subpath: string;
      readonly exportedName: string;
      readonly callableKind: 'function' | 'constructor';
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-declarations';
      readonly packageName: string;
      readonly subpath: string;
      readonly exportedName: string;
      readonly callableKind: 'function' | 'constructor';
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-inventory';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'static_tool';
    };

export interface ReleaseOverloadLossResult {
  readonly validatorVersion: typeof RELEASE_OVERLOAD_LOSS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseOverloadLossDiagnostic[];
}

interface NormalizedGroup extends ReleaseCallableDeclarationGroup {
  readonly publicSignatures: ReadonlySet<string>;
}
interface NormalizedInventory {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly groups: ReadonlyMap<string, NormalizedGroup>;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const groupKey = (
  group: Pick<ReleaseCallableDeclarationGroup, 'subpath' | 'exportedName' | 'callableKind'>,
) => JSON.stringify([group.subpath, group.exportedName, group.callableKind]);
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizeInventory(value: unknown): NormalizedInventory {
  if (!isObject(value)) return invalid();
  const { packageName, inventoryComplete, declarations } = value;
  if (
    typeof packageName !== 'string' ||
    packageName.length > MAX_PACKAGE_NAME_LENGTH ||
    !PACKAGE_PATTERN.test(packageName) ||
    typeof inventoryComplete !== 'boolean' ||
    !Array.isArray(declarations) ||
    declarations.length > MAX_GROUPS
  )
    return invalid();

  const groups = new Map<string, NormalizedGroup>();
  let signatureCount = 0;
  for (let index = 0; index < declarations.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(declarations, index)) return invalid();
    const raw = declarations[index];
    if (!isObject(raw)) return invalid();
    const { subpath, exportedName, callableKind, extraction, declarationsComplete, signatures } =
      raw;
    if (
      raw.packageName !== packageName ||
      typeof subpath !== 'string' ||
      subpath.length > MAX_SUBPATH_LENGTH ||
      !SUBPATH_PATTERN.test(subpath) ||
      typeof exportedName !== 'string' ||
      exportedName.length > MAX_EXPORTED_NAME_LENGTH ||
      !NAME_PATTERN.test(exportedName) ||
      (callableKind !== 'function' && callableKind !== 'constructor') ||
      (extraction !== 'resolved' && extraction !== 'ambiguous') ||
      typeof declarationsComplete !== 'boolean' ||
      !Array.isArray(signatures)
    )
      return invalid();

    const publicSignatures = new Set<string>();
    const seenSignatures = new Set<string>();
    for (let signatureIndex = 0; signatureIndex < signatures.length; signatureIndex += 1) {
      if (!Object.prototype.hasOwnProperty.call(signatures, signatureIndex)) return invalid();
      const signature = signatures[signatureIndex];
      if (!isObject(signature)) return invalid();
      if (
        typeof signature.identity !== 'string' ||
        signature.identity.length > MAX_SIGNATURE_IDENTITY_LENGTH ||
        !SIGNATURE_IDENTITY_PATTERN.test(signature.identity) ||
        (signature.role !== 'overload' && signature.role !== 'implementation')
      )
        return invalid();
      signatureCount += 1;
      if (signatureCount > MAX_SIGNATURES || seenSignatures.has(signature.identity))
        return invalid();
      seenSignatures.add(signature.identity);
      if (signature.role === 'overload') publicSignatures.add(signature.identity);
    }

    const group = {
      packageName,
      subpath,
      exportedName,
      callableKind,
      extraction,
      declarationsComplete,
      signatures: signatures as ReleaseOverloadSignature[],
      publicSignatures,
    } as NormalizedGroup;
    const key = groupKey(group);
    if (groups.has(key)) return invalid();
    groups.set(key, group);
  }
  return { packageName, inventoryComplete, groups };
}

/**
 * Compares opaque signature identities supplied by a caller-resolved extractor.
 * It does not parse declarations, check assignability, or choose release versions.
 */
export function compareReleaseOverloadLoss(
  input: CompareReleaseOverloadLossInput,
): ReleaseOverloadLossResult {
  if (!isObject(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.packageName !== head.packageName) return invalid();

  const diagnostics: ReleaseOverloadLossDiagnostic[] = [];
  for (const [side, inventory] of [
    ['base', base],
    ['head', head],
  ] as const) {
    if (!inventory.inventoryComplete) {
      diagnostics.push({
        code: 'incomplete-inventory',
        packageName: inventory.packageName,
        side,
        evidenceLevel: 'static_tool',
      });
    }
    for (const group of inventory.groups.values()) {
      if (group.extraction === 'ambiguous') {
        diagnostics.push({
          code: 'ambiguous-extraction',
          packageName: group.packageName,
          subpath: group.subpath,
          exportedName: group.exportedName,
          callableKind: group.callableKind,
          side,
          evidenceLevel: 'static_tool',
        });
      }
      if (!group.declarationsComplete) {
        diagnostics.push({
          code: 'incomplete-declarations',
          packageName: group.packageName,
          subpath: group.subpath,
          exportedName: group.exportedName,
          callableKind: group.callableKind,
          side,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  if (base.inventoryComplete && head.inventoryComplete) {
    for (const [key, before] of base.groups) {
      const after = head.groups.get(key);
      if (!after) continue;
      if (
        before.extraction !== 'resolved' ||
        after.extraction !== 'resolved' ||
        !before.declarationsComplete ||
        !after.declarationsComplete
      )
        continue;
      for (const identity of [...before.publicSignatures].sort(compare)) {
        if (!after.publicSignatures.has(identity)) {
          diagnostics.push({
            code: 'overload-lost',
            packageName: base.packageName,
            subpath: before.subpath,
            exportedName: before.exportedName,
            callableKind: before.callableKind,
            lostSignatureIdentity: identity,
            alternativesRemain: after.publicSignatures.size > 0,
            evidenceLevel: 'static_tool',
          });
        }
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compare(a.code, b.code) ||
      compare('subpath' in a ? a.subpath : '', 'subpath' in b ? b.subpath : '') ||
      compare(
        'exportedName' in a ? a.exportedName : '',
        'exportedName' in b ? b.exportedName : '',
      ) ||
      compare(
        'callableKind' in a ? a.callableKind : '',
        'callableKind' in b ? b.callableKind : '',
      ) ||
      compare(
        'lostSignatureIdentity' in a ? a.lostSignatureIdentity : '',
        'lostSignatureIdentity' in b ? b.lostSignatureIdentity : '',
      ) ||
      compare('side' in a ? a.side : '', 'side' in b ? b.side : ''),
  );
  return {
    validatorVersion: RELEASE_OVERLOAD_LOSS_VERSION,
    status: diagnostics.some((item) => item.code !== 'overload-lost') ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
