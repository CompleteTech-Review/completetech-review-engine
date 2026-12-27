import { parseReviewCommand, REVIEW_COMMAND_HELP, type ReviewCommand } from '@ctr/core';

type Operation = Exclude<ReviewCommand['kind'], 'help'>;
type Command = Exclude<ReviewCommand, { kind: 'help' }>;
type Scope = Readonly<{ actorId: number; repositoryId: number; pullRequest: number; head: string }>;
export type CommandContext = Scope & Readonly<{ verified: boolean }>;
export type PermissionEvidence = Scope &
  Readonly<{
    operation: Operation;
    decision: 'allow' | 'deny';
    permission: 'none' | 'read' | 'triage' | 'write' | 'maintain' | 'admin';
  }>;
type Audit = Readonly<{
  operation: Operation | 'unrecognized';
  outcome: 'allowed' | 'denied' | 'unavailable' | 'unrecognized';
}>;
type Dependencies = Readonly<{
  lookup: (
    request: Scope & Readonly<{ operation: Operation }>,
  ) => Promise<PermissionEvidence | null>;
  audit: (record: Audit) => Promise<void>;
}>;
type Result =
  | Readonly<{ status: 'authorized'; command: Command; scope: Scope }>
  | Readonly<{ status: 'help'; help: typeof REVIEW_COMMAND_HELP }>
  | Readonly<{ status: 'denied' | 'unavailable' }>;

function validScope(scope: CommandContext): boolean {
  return (
    scope.verified === true &&
    [scope.actorId, scope.repositoryId, scope.pullRequest].every(
      (id) => Number.isSafeInteger(id) && id > 0,
    ) &&
    typeof scope.head === 'string' &&
    /^[0-9a-f]{40}$/.test(scope.head)
  );
}

/** Caller must provide authenticated context and live, trusted permission evidence. */
export async function authorizeReviewCommand(
  input: unknown,
  context: CommandContext,
  dependencies: Dependencies,
): Promise<Result> {
  const command = parseReviewCommand(input);
  let result: Result;
  let record: Audit;
  if (command.kind === 'help') {
    result = { status: 'help', help: REVIEW_COMMAND_HELP };
    record = { operation: 'unrecognized', outcome: 'unrecognized' };
  } else if (!validScope(context)) {
    result = { status: 'denied' };
    record = { operation: command.kind, outcome: 'denied' };
  } else {
    // Capture the trusted binding before awaiting external code.
    const scope: Scope = Object.freeze({
      actorId: context.actorId,
      repositoryId: context.repositoryId,
      pullRequest: context.pullRequest,
      head: context.head,
    });
    let evidence: PermissionEvidence | null;
    try {
      evidence = await dependencies.lookup(Object.freeze({ ...scope, operation: command.kind }));
    } catch {
      evidence = null;
    }
    if (!evidence) {
      result = { status: 'unavailable' };
      record = { operation: command.kind, outcome: 'unavailable' };
    } else {
      const allowed =
        evidence.decision === 'allow' &&
        evidence.operation === command.kind &&
        evidence.actorId === scope.actorId &&
        evidence.repositoryId === scope.repositoryId &&
        evidence.pullRequest === scope.pullRequest &&
        evidence.head === scope.head &&
        (command.kind !== 'full' || ['write', 'maintain', 'admin'].includes(evidence.permission));
      result = allowed ? { status: 'authorized', command, scope } : { status: 'denied' };
      record = { operation: command.kind, outcome: allowed ? 'allowed' : 'denied' };
    }
  }
  try {
    await dependencies.audit(Object.freeze(record));
  } catch {
    return { status: 'unavailable' };
  }
  return result;
}
