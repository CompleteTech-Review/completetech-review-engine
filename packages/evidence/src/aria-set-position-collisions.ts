import { mapAriaRuleEvidence } from './aria-rule-evidence.js';
import { repositoryRelativePath } from './changed-lines.js';
import type {
  AriaExecutionProvenance,
  AriaLocation,
  AriaRuleMapping,
} from './aria-rule-evidence.js';

export const ARIA_SET_POSITION_COLLISIONS_VERSION = '1.0.0';
export const ARIA_SET_POSITION_COLLISIONS_MAX_ITEMS = 1000;
const IDENTIFIER = /^[A-Za-z0-9_@][A-Za-z0-9_@./:-]{0,127}$/u;

/** One caller-resolved visible member and its explicit aria-posinset value. */
export interface AriaSetPositionMember {
  readonly ownerId: string | null;
  readonly memberId: string;
  readonly levelId: string;
  readonly position: number;
  readonly complete: boolean;
  readonly location: AriaLocation;
}

export interface AriaSetPositionWitness {
  readonly memberId: string;
  readonly location: AriaLocation;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function validLocation(value: unknown): value is AriaLocation {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const loc = value as AriaLocation;
  if (
    typeof loc.path === 'string' &&
    loc.path.length > 0 &&
    loc.path.length <= 512 &&
    Number.isSafeInteger(loc.line) &&
    loc.line > 0 &&
    (loc.column === undefined || (Number.isSafeInteger(loc.column) && loc.column > 0))
  ) {
    try {
      repositoryRelativePath(loc.path, 'invalid_input');
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

function locationKey(location: AriaLocation): string {
  return JSON.stringify([location.path, location.line, location.column ?? 0]);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Finds explicit position collisions in caller-normalized sets. No DOM traversal is performed. */
export function detectAriaSetPositionCollisions(
  provenance: AriaExecutionProvenance,
  mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] },
  rule: string,
  members: readonly AriaSetPositionMember[],
): {
  readonly validatorVersion: typeof ARIA_SET_POSITION_COLLISIONS_VERSION;
  readonly mappingVersion: string;
  readonly diagnostics: readonly (ReturnType<typeof mapAriaRuleEvidence>['diagnostics'][number] & {
    readonly ownerId: string;
    readonly levelId: string;
    readonly position: number;
    readonly witnesses: readonly AriaSetPositionWitness[];
  })[];
  readonly inconclusive: number;
  readonly incompleteSets: number;
} {
  if (
    !identifier(rule) ||
    !Array.isArray(members) ||
    members.length > ARIA_SET_POSITION_COLLISIONS_MAX_ITEMS
  )
    throw new Error('invalid normalized input');

  const groups = new Map<
    string,
    {
      ownerId: string;
      levelId: string;
      position: number;
      witnesses: Map<string, AriaSetPositionWitness>;
    }
  >();
  const incomplete = new Set<string>();
  let inconclusive = 0;

  for (let index = 0; index < members.length; index++) {
    if (!Object.hasOwn(members, index)) throw new Error('invalid normalized input');
    const member = members[index];
    if (
      !member ||
      !(member.ownerId === null || identifier(member.ownerId)) ||
      !identifier(member.memberId) ||
      !identifier(member.levelId) ||
      !Number.isSafeInteger(member.position) ||
      member.position < 1 ||
      typeof member.complete !== 'boolean' ||
      !validLocation(member.location)
    )
      throw new Error('invalid normalized input');

    if (member.ownerId === null) {
      inconclusive++;
      continue;
    }
    const setKey = JSON.stringify([member.ownerId, member.levelId]);
    if (!member.complete) incomplete.add(setKey);
    const key = JSON.stringify([member.ownerId, member.levelId, member.position]);
    const group = groups.get(key) ?? {
      ownerId: member.ownerId,
      levelId: member.levelId,
      position: member.position,
      witnesses: new Map<string, AriaSetPositionWitness>(),
    };
    const previous = group.witnesses.get(member.memberId);
    const witness = {
      memberId: member.memberId,
      location: {
        path: member.location.path,
        line: member.location.line,
        ...(member.location.column === undefined ? {} : { column: member.location.column }),
      },
    };
    if (!previous || compareText(locationKey(witness.location), locationKey(previous.location)) < 0)
      group.witnesses.set(member.memberId, witness);
    groups.set(key, group);
  }

  const collisions = [...groups.values()]
    .filter((group) => group.witnesses.size > 1)
    .sort(
      (left, right) =>
        compareText(left.ownerId, right.ownerId) ||
        compareText(left.levelId, right.levelId) ||
        left.position - right.position,
    );
  const observations = collisions.map((group) => {
    const witnesses = [...group.witnesses.values()].sort((left, right) =>
      compareText(left.memberId, right.memberId),
    );
    return { rule, location: witnesses[0]!.location };
  });
  const mapped = mapAriaRuleEvidence(provenance, mappings, observations);
  return {
    validatorVersion: ARIA_SET_POSITION_COLLISIONS_VERSION,
    mappingVersion: mapped.mappingVersion,
    diagnostics: mapped.diagnostics.map((diagnostic, index) => ({
      ...diagnostic,
      ownerId: collisions[index]!.ownerId,
      levelId: collisions[index]!.levelId,
      position: collisions[index]!.position,
      witnesses: [...collisions[index]!.witnesses.values()].sort((left, right) =>
        compareText(left.memberId, right.memberId),
      ),
    })),
    inconclusive,
    incompleteSets: incomplete.size,
  };
}
