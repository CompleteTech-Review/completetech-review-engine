import {
  diffProtobufFields,
  type ProtobufInventory,
  type ProtobufMessage,
  type ProtobufSourceRef,
} from './protobuf-field-delta.js';

/** Comparison of caller-normalized protobuf message packages; no files or tools are run. */
export const PROTOBUF_PACKAGE_MOVES_VERSION = '1.0.0';

export interface ProtobufMessagePackage {
  /** Exact fully qualified message name, including nested message segments. */
  readonly fullName: string;
  /**
   * Explicitly supplied proto package name. Use `""` for the unnamed root package.
   * When non-empty, `fullName` must start with `${packageName}.`.
   */
  readonly packageName: string;
}

export interface ProtobufMessageAssociation {
  readonly beforeFullName: string;
  readonly afterFullName: string;
}

export interface DiffProtobufPackageMovesInput {
  readonly before: ProtobufInventory;
  readonly after: ProtobufInventory;
  readonly beforePackages: readonly ProtobufMessagePackage[];
  readonly afterPackages: readonly ProtobufMessagePackage[];
  readonly associations: readonly ProtobufMessageAssociation[];
}

export type ProtobufPackageMoveDiagnostic =
  | {
      readonly code: 'inventory-incomplete' | 'inventory-unknown';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-message';
      readonly fullName: string;
      readonly side: 'before' | 'after';
      readonly source?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unresolved-association';
      readonly beforeFullName: string;
      readonly afterFullName: string;
      readonly missingSide: 'before' | 'after' | 'both';
      readonly beforeSource?: ProtobufSourceRef;
      readonly afterSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'package-moved';
      readonly beforeFullName: string;
      readonly afterFullName: string;
      readonly beforePackage: string;
      readonly afterPackage: string;
      readonly beforeLocalName: string;
      readonly afterLocalName: string;
      readonly beforeSource?: ProtobufSourceRef;
      readonly afterSource?: ProtobufSourceRef;
      readonly uncertain: boolean;
      readonly wireCompatibilityClaim: 'none';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'removed-message';
      readonly fullName: string;
      readonly packageName: string;
      readonly localName: string;
      readonly beforeSource?: ProtobufSourceRef;
      readonly evidenceLevel: 'static_tool';
    };

export interface ProtobufUnchangedIdentity {
  readonly beforeFullName: string;
  readonly afterFullName: string;
  readonly packageName: string;
  readonly localName: string;
  readonly beforeSource?: ProtobufSourceRef;
  readonly afterSource?: ProtobufSourceRef;
  readonly uncertain: boolean;
  readonly evidenceLevel: 'static_tool';
}

export interface ProtobufSamePackageRename {
  readonly beforeFullName: string;
  readonly afterFullName: string;
  readonly packageName: string;
  readonly beforeLocalName: string;
  readonly afterLocalName: string;
  readonly beforeSource?: ProtobufSourceRef;
  readonly afterSource?: ProtobufSourceRef;
  readonly uncertain: boolean;
  readonly evidenceLevel: 'static_tool';
}

export interface ProtobufPackageMovesResult {
  readonly validatorVersion: typeof PROTOBUF_PACKAGE_MOVES_VERSION;
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly ProtobufPackageMoveDiagnostic[];
  readonly unchanged: readonly ProtobufUnchangedIdentity[];
  readonly samePackageRenames: readonly ProtobufSamePackageRename[];
}

interface PackageRecord {
  readonly packageName: string;
  readonly localName: string;
}

const MAX_MESSAGES = 1000;
const MAX_ASSOCIATIONS = 1000;
const FULL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/;

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function normalizePackageMap(
  raw: unknown,
  messages: Map<string, ProtobufMessage>,
): Map<string, PackageRecord> {
  if (!Array.isArray(raw) || raw.length > MAX_MESSAGES) return invalid();
  const map = new Map<string, PackageRecord>();

  for (let i = 0; i < raw.length; i++) {
    if (!(i in raw)) return invalid();
    const entry = raw[i];
    if (!isPlainObject(entry)) return invalid();
    const { fullName, packageName } = entry;
    if (
      typeof fullName !== 'string' ||
      fullName.length === 0 ||
      fullName.length > 256 ||
      !FULL_NAME_RE.test(fullName) ||
      typeof packageName !== 'string' ||
      packageName.length > 256 ||
      (packageName.length > 0 && !FULL_NAME_RE.test(packageName))
    ) {
      return invalid();
    }
    if (!messages.has(fullName) || map.has(fullName)) return invalid();

    let localName: string;
    if (packageName.length === 0) {
      localName = fullName;
    } else {
      const prefix = `${packageName}.`;
      if (!fullName.startsWith(prefix) || fullName.length <= prefix.length) return invalid();
      localName = fullName.slice(prefix.length);
    }

    map.set(fullName, { packageName, localName });
  }

  if (map.size !== messages.size) return invalid();
  return map;
}

function normalizeAssociations(raw: unknown): ProtobufMessageAssociation[] {
  if (!Array.isArray(raw) || raw.length > MAX_ASSOCIATIONS) return invalid();
  const seenBefore = new Set<string>();
  const seenAfter = new Set<string>();
  const normalized: ProtobufMessageAssociation[] = [];

  for (let i = 0; i < raw.length; i++) {
    if (!(i in raw)) return invalid();
    const entry = raw[i];
    if (!isPlainObject(entry)) return invalid();
    const { beforeFullName, afterFullName } = entry;
    if (
      typeof beforeFullName !== 'string' ||
      beforeFullName.length === 0 ||
      beforeFullName.length > 256 ||
      !FULL_NAME_RE.test(beforeFullName) ||
      typeof afterFullName !== 'string' ||
      afterFullName.length === 0 ||
      afterFullName.length > 256 ||
      !FULL_NAME_RE.test(afterFullName)
    ) {
      return invalid();
    }
    if (seenBefore.has(beforeFullName) || seenAfter.has(afterFullName)) return invalid();
    seenBefore.add(beforeFullName);
    seenAfter.add(afterFullName);
    normalized.push({ beforeFullName, afterFullName });
  }

  normalized.sort(
    (a, b) =>
      compareText(a.beforeFullName, b.beforeFullName) ||
      compareText(a.afterFullName, b.afterFullName),
  );
  return normalized;
}

/** Caller must authenticate and bind inventories, package metadata, and associations to revisions. */
export function diffProtobufPackageMoves(
  input: DiffProtobufPackageMovesInput,
): ProtobufPackageMovesResult {
  if (!isPlainObject(input)) return invalid();

  // Reuse the field comparator's bounded normalized-input validation for both inventories.
  diffProtobufFields({ before: input.before, after: input.after });

  const beforeMessages = new Map<string, ProtobufMessage>(
    input.before.messages.map((message) => [message.fullName, message]),
  );
  const afterMessages = new Map<string, ProtobufMessage>(
    input.after.messages.map((message) => [message.fullName, message]),
  );
  const beforePackages = normalizePackageMap(input.beforePackages, beforeMessages);
  const afterPackages = normalizePackageMap(input.afterPackages, afterMessages);
  const associations = normalizeAssociations(input.associations);

  const diagnostics: ProtobufPackageMoveDiagnostic[] = [];
  const unchanged: ProtobufUnchangedIdentity[] = [];
  const samePackageRenames: ProtobufSamePackageRename[] = [];
  let inconclusive = false;

  if (input.before.status !== 'complete') {
    inconclusive = true;
    diagnostics.push({
      code: input.before.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      side: 'before',
      evidenceLevel: 'static_tool',
    });
  }
  if (input.after.status !== 'complete') {
    inconclusive = true;
    diagnostics.push({
      code: input.after.status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
      side: 'after',
      evidenceLevel: 'static_tool',
    });
  }

  const incompleteMessages: ProtobufPackageMoveDiagnostic[] = [];
  for (const message of [...beforeMessages.values()].sort((a, b) =>
    compareText(a.fullName, b.fullName),
  )) {
    if (message.incomplete) {
      inconclusive = true;
      incompleteMessages.push({
        code: 'incomplete-message',
        fullName: message.fullName,
        side: 'before',
        ...(message.source ? { source: message.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }
  for (const message of [...afterMessages.values()].sort((a, b) =>
    compareText(a.fullName, b.fullName),
  )) {
    if (message.incomplete) {
      inconclusive = true;
      incompleteMessages.push({
        code: 'incomplete-message',
        fullName: message.fullName,
        side: 'after',
        ...(message.source ? { source: message.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }
  diagnostics.push(...incompleteMessages);

  const associatedBefore = new Set<string>();
  for (const association of associations) {
    associatedBefore.add(association.beforeFullName);
    const beforeMsg = beforeMessages.get(association.beforeFullName);
    const afterMsg = afterMessages.get(association.afterFullName);

    if (!beforeMsg || !afterMsg) {
      inconclusive = true;
      const missingSide = !beforeMsg && !afterMsg ? 'both' : !beforeMsg ? 'before' : 'after';
      diagnostics.push({
        code: 'unresolved-association',
        beforeFullName: association.beforeFullName,
        afterFullName: association.afterFullName,
        missingSide,
        ...(beforeMsg?.source ? { beforeSource: beforeMsg.source } : {}),
        ...(afterMsg?.source ? { afterSource: afterMsg.source } : {}),
        evidenceLevel: 'static_tool',
      });
      continue;
    }

    const beforePkg = beforePackages.get(association.beforeFullName)!;
    const afterPkg = afterPackages.get(association.afterFullName)!;
    const uncertain =
      input.before.status !== 'complete' ||
      input.after.status !== 'complete' ||
      Boolean(beforeMsg.incomplete) ||
      Boolean(afterMsg.incomplete);

    if (beforePkg.packageName !== afterPkg.packageName) {
      diagnostics.push({
        code: 'package-moved',
        beforeFullName: association.beforeFullName,
        afterFullName: association.afterFullName,
        beforePackage: beforePkg.packageName,
        afterPackage: afterPkg.packageName,
        beforeLocalName: beforePkg.localName,
        afterLocalName: afterPkg.localName,
        ...(beforeMsg.source ? { beforeSource: beforeMsg.source } : {}),
        ...(afterMsg.source ? { afterSource: afterMsg.source } : {}),
        uncertain,
        wireCompatibilityClaim: 'none',
        evidenceLevel: 'static_tool',
      });
    } else if (association.beforeFullName === association.afterFullName) {
      unchanged.push({
        beforeFullName: association.beforeFullName,
        afterFullName: association.afterFullName,
        packageName: beforePkg.packageName,
        localName: beforePkg.localName,
        ...(beforeMsg.source ? { beforeSource: beforeMsg.source } : {}),
        ...(afterMsg.source ? { afterSource: afterMsg.source } : {}),
        uncertain,
        evidenceLevel: 'static_tool',
      });
    } else {
      samePackageRenames.push({
        beforeFullName: association.beforeFullName,
        afterFullName: association.afterFullName,
        packageName: beforePkg.packageName,
        beforeLocalName: beforePkg.localName,
        afterLocalName: afterPkg.localName,
        ...(beforeMsg.source ? { beforeSource: beforeMsg.source } : {}),
        ...(afterMsg.source ? { afterSource: afterMsg.source } : {}),
        uncertain,
        evidenceLevel: 'static_tool',
      });
    }
  }

  if (input.after.status === 'complete') {
    const removed = [...beforeMessages.values()]
      .filter(
        (message) =>
          !afterMessages.has(message.fullName) && !associatedBefore.has(message.fullName),
      )
      .sort((a, b) => compareText(a.fullName, b.fullName));

    for (const message of removed) {
      const pkg = beforePackages.get(message.fullName)!;
      diagnostics.push({
        code: 'removed-message',
        fullName: message.fullName,
        packageName: pkg.packageName,
        localName: pkg.localName,
        ...(message.source ? { beforeSource: message.source } : {}),
        evidenceLevel: 'static_tool',
      });
    }
  }

  return {
    validatorVersion: PROTOBUF_PACKAGE_MOVES_VERSION,
    status: inconclusive ? 'inconclusive' : 'compared',
    diagnostics,
    unchanged,
    samePackageRenames,
  };
}
