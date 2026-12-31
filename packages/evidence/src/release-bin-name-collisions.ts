/** Offline comparison of CLI bin name collisions within explicit consumer sets. */
export const RELEASE_BIN_NAME_COLLISIONS_VERSION = '1.0.0';

const MAX_PACKAGES = 500;
const MAX_BINS_PER_PACKAGE = 200;
const MAX_CONSUMERS = 100;
const MAX_MEMBERS_PER_CONSUMER = 500;
const MAX_PACKAGE_NAME_LENGTH = 214;
const MAX_COMMAND_NAME_LENGTH = 128;
const MAX_CONSUMER_NAME_LENGTH = 128;
const MAX_TARGET_PATH_LENGTH = 512;

const PACKAGE_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const COMMAND_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

export interface ReleaseBinEntry {
  readonly commandName: string;
  readonly targetPath: string;
}

export interface ReleaseBinPackageInventory {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly bins: readonly ReleaseBinEntry[];
}

export interface ReleaseBinSnapshot {
  readonly inventoryComplete: boolean;
  readonly packages: readonly ReleaseBinPackageInventory[];
}

export interface ReleaseBinConsumerGroup {
  readonly name: string;
  readonly membershipComplete: boolean;
  readonly packages: readonly string[];
}

export interface CompareReleaseBinNameCollisionsInput {
  readonly before: ReleaseBinSnapshot;
  readonly after: ReleaseBinSnapshot;
  readonly consumers: readonly ReleaseBinConsumerGroup[];
}

export interface ReleaseBinProvider {
  readonly packageName: string;
  readonly targetPath: string;
}

export interface ReleaseBinCollisionRecord {
  readonly consumer: string;
  readonly commandName: string;
  readonly beforeProviders: readonly ReleaseBinProvider[];
  readonly afterProviders: readonly ReleaseBinProvider[];
  readonly addedProviders: readonly string[];
  readonly evidenceLevel: 'static_tool';
}

export interface ReleaseBinTargetChangeRecord {
  readonly consumer: string;
  readonly commandName: string;
  readonly packageName: string;
  readonly beforeTargetPath: string;
  readonly afterTargetPath: string;
  readonly evidenceLevel: 'static_tool';
}

export type ReleaseBinCollisionDiagnostic =
  | {
      readonly code: 'incomplete-snapshot-inventory';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-consumer-membership';
      readonly consumer: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'incomplete-package-inventory';
      readonly side: 'before' | 'after';
      readonly consumer: string;
      readonly packageName: string;
      readonly evidenceLevel: 'static_tool';
    };

export interface ReleaseBinNameCollisionsResult {
  readonly validatorVersion: typeof RELEASE_BIN_NAME_COLLISIONS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseBinCollisionDiagnostic[];
  readonly newCollisions: readonly ReleaseBinCollisionRecord[];
  readonly persistingCollisions: readonly ReleaseBinCollisionRecord[];
  readonly targetChanges: readonly ReleaseBinTargetChangeRecord[];
}

interface NormalizedPackage {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly bins: ReadonlyMap<string, string>;
}

interface NormalizedSnapshot {
  readonly inventoryComplete: boolean;
  readonly packages: ReadonlyMap<string, NormalizedPackage>;
}

interface NormalizedConsumer {
  readonly name: string;
  readonly membershipComplete: boolean;
  readonly packages: readonly string[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

function normalizePackageName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PACKAGE_NAME_LENGTH ||
    !PACKAGE_NAME_RE.test(value)
  ) {
    return invalid();
  }
  return value;
}

function normalizeTargetPath(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TARGET_PATH_LENGTH) {
    return invalid();
  }
  const stripped = value.startsWith('./') ? value.slice(2) : value;
  if (stripped.length === 0 || stripped.startsWith('/') || stripped.endsWith('/')) {
    return invalid();
  }
  const parts = stripped.split('/');
  for (const part of parts) {
    if (part === '.' || part === '..' || !SAFE_SEGMENT_RE.test(part)) {
      return invalid();
    }
  }
  return parts.join('/');
}

function normalizeSnapshot(value: unknown): NormalizedSnapshot {
  if (!isObject(value)) return invalid();
  const { inventoryComplete, packages } = value;
  if (
    typeof inventoryComplete !== 'boolean' ||
    !Array.isArray(packages) ||
    packages.length > MAX_PACKAGES
  ) {
    return invalid();
  }

  const normalizedPackages = new Map<string, NormalizedPackage>();
  for (let i = 0; i < packages.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(packages, i)) return invalid();
    const raw = packages[i];
    if (!isObject(raw)) return invalid();
    const packageName = normalizePackageName(raw.packageName);
    if (
      typeof raw.inventoryComplete !== 'boolean' ||
      !Array.isArray(raw.bins) ||
      raw.bins.length > MAX_BINS_PER_PACKAGE ||
      normalizedPackages.has(packageName)
    ) {
      return invalid();
    }
    const bins = new Map<string, string>();
    for (let j = 0; j < raw.bins.length; j += 1) {
      if (!Object.prototype.hasOwnProperty.call(raw.bins, j)) return invalid();
      const entry = raw.bins[j];
      if (!isObject(entry)) return invalid();
      const { commandName, targetPath } = entry;
      if (
        typeof commandName !== 'string' ||
        commandName.length === 0 ||
        commandName.length > MAX_COMMAND_NAME_LENGTH ||
        !COMMAND_NAME_RE.test(commandName) ||
        bins.has(commandName)
      ) {
        return invalid();
      }
      bins.set(commandName, normalizeTargetPath(targetPath));
    }
    normalizedPackages.set(packageName, {
      packageName,
      inventoryComplete: raw.inventoryComplete,
      bins,
    });
  }

  return { inventoryComplete, packages: normalizedPackages };
}

function normalizeConsumers(value: unknown): NormalizedConsumer[] {
  if (!Array.isArray(value) || value.length > MAX_CONSUMERS) return invalid();
  const seenNames = new Set<string>();
  const normalized: NormalizedConsumer[] = [];
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) return invalid();
    const raw = value[i];
    if (
      !isObject(raw) ||
      typeof raw.name !== 'string' ||
      raw.name.length === 0 ||
      raw.name.length > MAX_CONSUMER_NAME_LENGTH ||
      typeof raw.membershipComplete !== 'boolean' ||
      !Array.isArray(raw.packages) ||
      raw.packages.length > MAX_MEMBERS_PER_CONSUMER ||
      seenNames.has(raw.name)
    ) {
      return invalid();
    }
    seenNames.add(raw.name);
    const seenMembers = new Set<string>();
    const packages: string[] = [];
    for (let j = 0; j < raw.packages.length; j += 1) {
      if (!Object.prototype.hasOwnProperty.call(raw.packages, j)) return invalid();
      const packageName = normalizePackageName(raw.packages[j]);
      if (seenMembers.has(packageName)) return invalid();
      seenMembers.add(packageName);
      packages.push(packageName);
    }
    packages.sort(compare);
    normalized.push({
      name: raw.name,
      membershipComplete: raw.membershipComplete,
      packages,
    });
  }
  normalized.sort((a, b) => compare(a.name, b.name));
  return normalized;
}

function groupCommands(
  snapshot: NormalizedSnapshot,
  memberPackages: readonly string[],
): Map<string, ReleaseBinProvider[]> {
  const byCommand = new Map<string, ReleaseBinProvider[]>();
  for (const packageName of memberPackages) {
    const pkg = snapshot.packages.get(packageName);
    if (pkg === undefined) continue;
    for (const [commandName, targetPath] of pkg.bins.entries()) {
      const list = byCommand.get(commandName);
      if (list === undefined) {
        byCommand.set(commandName, [{ packageName, targetPath }]);
      } else {
        list.push({ packageName, targetPath });
      }
    }
  }
  for (const providers of byCommand.values()) {
    providers.sort((a, b) => compare(a.packageName, b.packageName));
  }
  return byCommand;
}

function diagnosticOrder(
  a: ReleaseBinCollisionDiagnostic,
  b: ReleaseBinCollisionDiagnostic,
): number {
  return (
    compare(a.code, b.code) ||
    compare('consumer' in a ? a.consumer : '', 'consumer' in b ? b.consumer : '') ||
    compare('packageName' in a ? a.packageName : '', 'packageName' in b ? b.packageName : '') ||
    compare('side' in a ? a.side : '', 'side' in b ? b.side : '')
  );
}

/**
 * Compare normalized before and after npm bin mappings within explicit consumer
 * installation sets. Does not run package managers, read manifests, or infer
 * which executable wins.
 */
export function compareReleaseBinNameCollisions(
  input: CompareReleaseBinNameCollisionsInput,
): ReleaseBinNameCollisionsResult {
  if (!isObject(input)) return invalid();
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  const consumers = normalizeConsumers(input.consumers);

  const diagnostics: ReleaseBinCollisionDiagnostic[] = [];
  let inconclusive = false;

  for (const [side, snapshot] of [
    ['before', before],
    ['after', after],
  ] as const) {
    if (!snapshot.inventoryComplete) {
      inconclusive = true;
      diagnostics.push({
        code: 'incomplete-snapshot-inventory',
        side,
        evidenceLevel: 'static_tool',
      });
    }
  }

  const newCollisions: ReleaseBinCollisionRecord[] = [];
  const persistingCollisions: ReleaseBinCollisionRecord[] = [];
  const targetChanges: ReleaseBinTargetChangeRecord[] = [];

  const snapshotsReady = before.inventoryComplete && after.inventoryComplete;
  if (snapshotsReady) {
    for (const consumer of consumers) {
      let consumerReady = true;
      if (!consumer.membershipComplete) {
        inconclusive = true;
        consumerReady = false;
        diagnostics.push({
          code: 'incomplete-consumer-membership',
          consumer: consumer.name,
          evidenceLevel: 'static_tool',
        });
      }

      for (const packageName of consumer.packages) {
        for (const [side, snapshot] of [
          ['before', before],
          ['after', after],
        ] as const) {
          const pkg = snapshot.packages.get(packageName);
          if (pkg !== undefined && !pkg.inventoryComplete) {
            inconclusive = true;
            consumerReady = false;
            diagnostics.push({
              code: 'incomplete-package-inventory',
              side,
              consumer: consumer.name,
              packageName,
              evidenceLevel: 'static_tool',
            });
          }
        }
      }

      if (!consumerReady) continue;

      const beforeCommands = groupCommands(before, consumer.packages);
      const afterCommands = groupCommands(after, consumer.packages);
      const allCommands = [...new Set([...beforeCommands.keys(), ...afterCommands.keys()])].sort(
        compare,
      );

      for (const commandName of allCommands) {
        const beforeProviders = beforeCommands.get(commandName) ?? [];
        const afterProviders = afterCommands.get(commandName) ?? [];

        if (afterProviders.length >= 2) {
          const beforeNames = new Set(beforeProviders.map((provider) => provider.packageName));
          const addedProviders = afterProviders
            .map((provider) => provider.packageName)
            .filter((name) => !beforeNames.has(name));

          const record: ReleaseBinCollisionRecord = {
            consumer: consumer.name,
            commandName,
            beforeProviders,
            afterProviders,
            addedProviders,
            evidenceLevel: 'static_tool',
          };

          if (addedProviders.length > 0) {
            newCollisions.push(record);
          } else {
            persistingCollisions.push(record);
          }
        } else if (beforeProviders.length === 1 && afterProviders.length === 1) {
          const [beforeOnly] = beforeProviders;
          const [afterOnly] = afterProviders;
          if (
            beforeOnly !== undefined &&
            afterOnly !== undefined &&
            beforeOnly.packageName === afterOnly.packageName &&
            beforeOnly.targetPath !== afterOnly.targetPath
          ) {
            targetChanges.push({
              consumer: consumer.name,
              commandName,
              packageName: afterOnly.packageName,
              beforeTargetPath: beforeOnly.targetPath,
              afterTargetPath: afterOnly.targetPath,
              evidenceLevel: 'static_tool',
            });
          }
        }
      }
    }
  }

  diagnostics.sort(diagnosticOrder);
  const collisionOrder = (a: ReleaseBinCollisionRecord, b: ReleaseBinCollisionRecord) =>
    compare(a.consumer, b.consumer) || compare(a.commandName, b.commandName);
  newCollisions.sort(collisionOrder);
  persistingCollisions.sort(collisionOrder);
  targetChanges.sort(
    (a, b) =>
      compare(a.consumer, b.consumer) ||
      compare(a.commandName, b.commandName) ||
      compare(a.packageName, b.packageName),
  );

  return {
    validatorVersion: RELEASE_BIN_NAME_COLLISIONS_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    diagnostics,
    newCollisions,
    persistingCollisions,
    targetChanges,
  };
}
