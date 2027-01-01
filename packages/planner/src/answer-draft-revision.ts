import { assembleDraftRegister, type DraftIdentity } from './assemble-draft-register.js';
import {
  canonical,
  parsePreviewText,
  type ParsedPlannerPreview,
  type PlannerCommand,
} from './contract.js';

export type AcceptedAnswerCommand = Extract<
  PlannerCommand,
  { kind: 'answer_choices' | 'answer_text' }
>;

export interface OwnedDraftVersion {
  readonly sessionKey: string;
  readonly version: number;
  readonly answerRef: string | null;
  readonly answerFingerprint: string | null;
  readonly canonicalJson: string;
  readonly hash: string;
}

export interface AnswerDraftHistory {
  readonly sessionKey: string;
  readonly version: number;
  readonly identities: readonly DraftIdentity[];
  readonly versions: readonly OwnedDraftVersion[];
}

export interface AnswerDraftRevisionInput {
  readonly previous: AnswerDraftHistory;
  readonly expectedPreviousVersion: number;
  readonly answer: Readonly<{
    sessionKey: string;
    ref: string;
    command: AcceptedAnswerCommand;
  }>;
  readonly revision: Readonly<{
    summary: string;
    statements: Parameters<typeof assembleDraftRegister>[0]['statements'];
    tasks: readonly Readonly<{
      key: string;
      title: string;
      body: string;
      requirementIds: readonly string[];
    }>[];
    assumptions: readonly string[];
    openQuestions: readonly string[];
  }>;
}

export interface AnswerDraftRevision extends AnswerDraftHistory {
  readonly current: ParsedPlannerPreview;
}

const keyPattern = /^REQ-(?:0[1-9]|[1-9][0-9]|[1-9][0-9]{2})$/u;

function nonblank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function validatePriorIdentities(
  rawIdentities: readonly DraftIdentity[],
  historicalKeys: ReadonlySet<string>,
): DraftIdentity[] {
  if (!Array.isArray(rawIdentities)) throw new Error('invalid or ambiguous prior identity');
  const identities: DraftIdentity[] = [];
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const raw of rawIdentities) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new Error('invalid or ambiguous prior identity');
    const { id, key } = raw;
    if (
      !nonblank(id) ||
      typeof key !== 'string' ||
      !keyPattern.test(key) ||
      seenIds.has(id) ||
      seenKeys.has(key)
    )
      throw new Error('invalid or ambiguous prior identity');
    seenIds.add(id);
    seenKeys.add(key);
    identities.push({ id, key });
  }
  for (const key of historicalKeys) {
    if (!seenKeys.has(key)) throw new Error('incomplete prior identity history');
  }
  return identities;
}

function fingerprint(input: AnswerDraftRevisionInput): string {
  return JSON.stringify([canonical(input.answer.command), canonical(input.revision)]);
}

function cloneDraftVersion(version: OwnedDraftVersion): OwnedDraftVersion {
  return {
    sessionKey: version.sessionKey,
    version: version.version,
    answerRef: version.answerRef,
    answerFingerprint: version.answerFingerprint,
    canonicalJson: version.canonicalJson,
    hash: version.hash,
  };
}

function parsedVersion(version: OwnedDraftVersion): ParsedPlannerPreview {
  if (
    !version ||
    !Number.isSafeInteger(version.version) ||
    version.version <= 0 ||
    !nonblank(version.sessionKey) ||
    typeof version.canonicalJson !== 'string' ||
    !/^[a-f0-9]{64}$/u.test(version.hash)
  )
    throw new Error('invalid draft version');
  const parsed = parsePreviewText(version.canonicalJson);
  if (parsed.canonicalJson !== version.canonicalJson || parsed.hash !== version.hash)
    throw new Error('invalid draft version seal');
  return parsed;
}

/** Build an immutable next preview from an accepted answer and caller supplied revision. */
export function reviseDraftFromAnswer(input: AnswerDraftRevisionInput): AnswerDraftRevision {
  const { previous, answer } = input;
  if (
    !previous ||
    !nonblank(previous.sessionKey) ||
    !Number.isSafeInteger(previous.version) ||
    previous.version <= 0 ||
    !Number.isSafeInteger(input.expectedPreviousVersion) ||
    !nonblank(answer?.sessionKey) ||
    answer.sessionKey !== previous.sessionKey ||
    !nonblank(answer.ref) ||
    !answer.command ||
    (answer.command.kind !== 'answer_choices' && answer.command.kind !== 'answer_text')
  )
    throw new Error('invalid accepted answer binding');

  if (!Array.isArray(previous.versions) || previous.versions.length !== previous.version)
    throw new Error('invalid draft history');
  const versions: OwnedDraftVersion[] = [];
  const seenAnswerRefs = new Set<string>();
  const historicalKeys = new Set<string>();
  let latestParsed: ParsedPlannerPreview | undefined;
  for (let index = 0; index < previous.versions.length; index += 1) {
    const raw = previous.versions[index];
    if (!raw) throw new Error('invalid draft history');
    const existing = cloneDraftVersion(raw);
    if (existing.version !== index + 1 || existing.sessionKey !== previous.sessionKey)
      throw new Error('invalid draft history');
    const parsed = parsedVersion(existing);
    latestParsed = parsed;
    for (const requirement of parsed.document.requirements) historicalKeys.add(requirement.key);
    if (existing.answerRef !== null) {
      if (seenAnswerRefs.has(existing.answerRef)) throw new Error('ambiguous answer reference');
      seenAnswerRefs.add(existing.answerRef);
    }
    versions.push(existing);
  }
  if (!latestParsed) throw new Error('invalid draft history');
  const identities = validatePriorIdentities(previous.identities, historicalKeys);
  const answerFingerprint = fingerprint(input);
  const priorUse = versions.find((version) => version.answerRef === answer.ref);
  if (priorUse) {
    if (priorUse.answerFingerprint !== answerFingerprint)
      throw new Error('conflicting answer reuse');
    return {
      sessionKey: previous.sessionKey,
      version: previous.version,
      identities,
      versions,
      current: latestParsed,
    };
  }
  if (input.expectedPreviousVersion !== previous.version)
    throw new Error('stale draft predecessor');
  if (previous.version >= 2_147_483_647) throw new Error('draft versions exhausted');

  const register = assembleDraftRegister({
    summary: input.revision.summary,
    statements: input.revision.statements,
    assumptions: input.revision.assumptions,
    openQuestions: input.revision.openQuestions,
    priorIdentities: identities,
  });
  const document = parsePreviewText(
    JSON.stringify({
      schema: 'ctr.planner.preview/v1',
      summary: register.summary,
      requirements: register.requirements,
      items: input.revision.tasks.map(({ key, title, body, requirementIds }) => ({
        key,
        title,
        body,
        requirements: requirementIds.map((id) => {
          const identity = register.identities.find((candidate) => candidate.id === id);
          if (!identity) throw new Error('task references unknown requirement identity');
          return identity.key;
        }),
      })),
      assumptions: register.assumptions,
      openQuestions: register.openQuestions,
    }),
  );
  const nextVersion: OwnedDraftVersion = {
    sessionKey: previous.sessionKey,
    version: previous.version + 1,
    answerRef: answer.ref,
    answerFingerprint,
    canonicalJson: document.canonicalJson,
    hash: document.hash,
  };
  return {
    sessionKey: previous.sessionKey,
    version: nextVersion.version,
    identities: register.identities,
    versions: [...versions, nextVersion],
    current: document,
  };
}
