import { createHash, randomUUID } from 'node:crypto';
import {
  isPlannerCommandCandidate,
  type PlannerBinding as StoredBinding,
  type PlannerDraft,
  type PlannerLeaseInput,
  type PlannerOutcome,
  type PlannerReceipt,
  type PlannerReplyBodies,
  type PlannerStore,
} from '@ctr/db';
import {
  createPlannerCommentClient,
  PlannerTransportError,
  type PlannerBinding,
  type PlannerComment,
  type PlannerCommentClient,
} from '@ctr/github-app/planner';
import { parsePlannerCommand, parsePreviewText, PLANNER_HELP } from './contract.js';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const login = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const hash = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');

export type PlannerProcessResult =
  | Readonly<{
      kind: 'comment_receipt';
      ackable: true;
      decision: PlannerOutcome;
      receiptId: string;
      remoteCommentId: number;
      plannerWrites: false;
    }>
  | Readonly<{
      kind: 'interview_answer';
      ackable: true;
      auditId: string;
      decision: 'accepted' | 'denied' | 'invalid' | 'stale';
      plannerWrites: false;
    }>
  | Readonly<{
      kind: 'interview_answer';
      ackable: false;
      auditId: string;
      decision: 'unavailable';
      plannerWrites: false;
    }>
  | Readonly<{
      kind: 'ignored_delivery';
      ackable: true;
      auditId: string;
      reason: 'bot' | 'non_command';
      plannerWrites: false;
    }>
  | Readonly<{
      kind: 'unavailable' | 'busy' | 'uncertain';
      ackable: false;
      plannerWrites: false;
    }>;

export interface PlannerProcessorOptions {
  /** Server configuration, never copied from headers, command text or queue claims. */
  readonly allowedTenants: readonly string[];
  readonly store: PlannerStore;
  readonly plannerWrites?: false;
  /** Trusted implementation seam; the production CLI always uses the fixed-origin client. */
  readonly clientFactory?: (binding: PlannerBinding) => PlannerCommentClient;
}

interface RoundImport {
  readonly sessionKey: string;
  readonly roundLimit: number;
  readonly roundNumber: number;
  readonly commentId: number;
  readonly body: string;
  readonly questions: readonly Readonly<{
    question: number;
    position: number;
    specialistId: string;
    prompt: string;
    options: readonly Readonly<{ key: string; text: string }>[];
  }>[];
  readonly engagements: readonly Readonly<{ specialistId: string; reason: string }>[];
}

export class PlannerRuntimeError extends Error {
  constructor(
    readonly reason: 'configuration' | 'unavailable' | 'invalid_input' | 'registration_conflict',
  ) {
    super(`Planner runtime ${reason}`);
    this.name = 'PlannerRuntimeError';
  }
}

const unavailable = (kind: 'unavailable' | 'busy' | 'uncertain' = 'unavailable') =>
  Object.freeze({ kind, ackable: false as const, plannerWrites: false as const });

function transportBinding(binding: StoredBinding): PlannerBinding {
  return Object.freeze({
    app: 'planner',
    appId: binding.githubAppId,
    installationId: binding.githubInstallationId,
    repositoryId: binding.githubRepositoryId,
    owner: binding.owner,
    repo: binding.repo,
  });
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {};
}

function bodies(draft: PlannerDraft): PlannerReplyBodies {
  const preview = parsePreviewText(draft.documentJson);
  if (preview.hash !== draft.contentHash) throw new PlannerRuntimeError('unavailable');
  const identity = `Draft ${draft.version}, SHA-256 ${draft.contentHash}.`;
  const suffix = ' No issues, labels, milestones, Projects, fields or views were created.';
  return Object.freeze({
    dry_run_authorized:
      `Dry-run authorization recorded. ${identity} This is an unverified manual preview, ` +
      'not approval to create GitHub objects.' +
      suffix,
    dry_run_ready:
      `Dry run only. ${identity} Preview contains ${preview.document.items.length} planned ` +
      `items and ${preview.document.requirements.length} requirements.` +
      suffix,
    denied:
      'Dry-run authorization denied: the command author must have current repository write ' +
      'permission. No authorization was recorded. Post a new command after permissions change.' +
      suffix,
    stale:
      'This command or preview version is stale. No authorization was recorded. ' +
      'Use the current version and hash in a new comment.' +
      suffix,
    help: PLANNER_HELP + suffix,
    unsupported:
      'The answer grammar is recognized, but interview and draft regeneration are unavailable. ' +
      'No answer or regenerated draft was recorded.' +
      suffix,
    permission_unavailable:
      'Current repository permission could not be verified. No authorization was recorded. ' +
      'Try again with a new comment once access can be verified.' +
      suffix,
  });
}

function verified(receipt: PlannerReceipt): PlannerProcessResult {
  if (
    receipt.state !== 'verified' ||
    !Number.isSafeInteger(receipt.remoteCommentId) ||
    (receipt.remoteCommentId ?? 0) <= 0
  )
    return unavailable();
  return Object.freeze({
    kind: 'comment_receipt',
    ackable: true,
    decision: receipt.outcome,
    receiptId: receipt.id,
    remoteCommentId: receipt.remoteCommentId!,
    plannerWrites: false,
  });
}

function ownComment(comment: PlannerComment, receipt: PlannerReceipt): boolean {
  return (
    comment.issueNumber === receipt.issueNumber &&
    comment.appId === receipt.binding.githubAppId &&
    comment.actorType === 'Bot' &&
    hash(comment.body) === receipt.bodyHash &&
    comment.body === receipt.body
  );
}

/**
 * The only terminal success here is handling one comment command or ignoring one
 * audited non-command. It never means a generated plan or GitHub object write.
 */
export function createPlannerProcessor(options: PlannerProcessorOptions) {
  if (
    !options ||
    (options.plannerWrites !== undefined && options.plannerWrites !== false) ||
    !Array.isArray(options.allowedTenants) ||
    options.allowedTenants.length < 1 ||
    options.allowedTenants.length > 1000 ||
    options.allowedTenants.some((tenant) => typeof tenant !== 'string' || !uuid.test(tenant))
  )
    throw new PlannerRuntimeError('configuration');
  const tenants = new Set(options.allowedTenants);
  const store = options.store;
  const createClient = options.clientFactory ?? createPlannerCommentClient;
  const active = new Map<Promise<unknown>, AbortController>();
  let closed = false;

  function allowed(tenantId: string): boolean {
    return typeof tenantId === 'string' && tenants.has(tenantId);
  }

  async function execute(
    input: Readonly<{ tenantId: string; referenceId: string }>,
    signal: AbortSignal,
  ): Promise<PlannerProcessResult> {
    let client: PlannerCommentClient | undefined;
    let lease: PlannerLeaseInput | undefined;
    let postStarted = false;
    let uncertain = false;
    let mode: 'send' | 'reconcile' | undefined;
    try {
      if (signal.aborted) return unavailable();
      const loaded = await store.loadDelivery(input, signal);
      if (!loaded || signal.aborted) return unavailable();
      const delivery = structuredClone(loaded);
      if (delivery.retryBlocked) return unavailable('busy');
      const sender = record(delivery.payload.sender);
      const author = record(record(delivery.payload.comment).user);
      // Round edits are handled before command routing: their author is the bot,
      // but the actor to authorize is the human who edited the comment.
      if (delivery.action === 'edited' && delivery.observationFence) {
        const round = await store.getInterviewRound(
          { ...input, observationFence: delivery.observationFence },
          signal,
        );
        if (signal.aborted) return unavailable();
        if (round) {
          client = createClient(transportBinding(delivery.binding));
          const actorLogin =
            typeof sender.login === 'string' && login.test(sender.login)
              ? sender.login
              : 'unresolved';
          let permission: 'admin' | 'maintain' | 'write' | 'read' | 'none' = 'none';
          let permissionSource: 'github_live' | 'unresolved' = 'unresolved';
          let permissionCheckedAt = new Date().toISOString();
          let liveCommentHash: string | undefined;
          let liveAppId: number | null | undefined;
          let liveActorId: number | undefined;
          let liveUpdatedAt: string | undefined;
          let liveReadConfirmed = false;
          let liveScopeMatches: boolean | undefined;
          let liveActorIsBot: boolean | undefined;
          try {
            const live = await client.getComment(delivery.commentId, signal);
            liveReadConfirmed = true;
            if (live.id !== delivery.commentId || live.issueNumber !== delivery.issueNumber)
              liveScopeMatches = false;
            liveActorIsBot = live.actorType === 'Bot';
            liveCommentHash = hash(live.body);
            liveAppId = live.appId;
            liveActorId = live.actorId;
            liveUpdatedAt = live.updatedAt;
            const issue = await client.getIssue(delivery.issueNumber, signal);
            liveScopeMatches = liveScopeMatches !== false && issue.number === delivery.issueNumber;
            if (
              liveScopeMatches &&
              liveActorIsBot &&
              live.appId === delivery.binding.githubAppId &&
              live.actorId === delivery.commentAuthorId &&
              live.body === delivery.commentBody &&
              author.type === 'Bot'
            ) {
              if (
                sender.type === 'User' &&
                typeof sender.login === 'string' &&
                login.test(sender.login)
              ) {
                const checked = await client.getPermission(actorLogin, delivery.senderId, signal);
                if (checked.actorId === delivery.senderId) {
                  permission = checked.permission;
                  permissionSource = 'github_live';
                  permissionCheckedAt = checked.checkedAt;
                }
              }
            }
          } catch {
            // Unavailable live identity or permission cannot grant authority.
          }
          if (signal.aborted) return unavailable();
          const decision = await store.recordInterviewDecision(
            {
              ...input,
              observationFence: delivery.observationFence,
              actorId: delivery.senderId,
              actorLogin,
              permission,
              permissionSource,
              permissionCheckedAt,
              liveReadConfirmed,
              ...(liveScopeMatches === undefined ? {} : { liveScopeMatches }),
              ...(liveActorIsBot === undefined ? {} : { liveActorIsBot }),
              ...(liveCommentHash === undefined ? {} : { liveCommentHash }),
              ...(liveAppId === undefined ? {} : { liveAppId }),
              ...(liveActorId === undefined ? {} : { liveActorId }),
              ...(liveUpdatedAt === undefined ? {} : { liveUpdatedAt }),
            },
            signal,
          );
          if (signal.aborted) return unavailable();
          if (decision.outcome === 'unavailable')
            return Object.freeze({
              kind: 'interview_answer',
              ackable: false,
              auditId: decision.id,
              decision: 'unavailable',
              plannerWrites: false,
            });
          return Object.freeze({
            kind: 'interview_answer',
            ackable: true,
            auditId: decision.id,
            decision: decision.outcome,
            plannerWrites: false,
          });
        }
      }
      const ignoredReason =
        sender.type === 'Bot' && author.type === 'Bot'
          ? 'bot'
          : !isPlannerCommandCandidate(delivery.commentBody)
            ? 'non_command'
            : undefined;
      if (ignoredReason) {
        const ignored = await store.ignoreDelivery({ ...input, reason: ignoredReason }, signal);
        if (signal.aborted) return unavailable();
        return Object.freeze({
          kind: 'ignored_delivery',
          ackable: true,
          auditId: ignored.auditId,
          reason: ignoredReason,
          plannerWrites: false,
        });
      }
      if (!delivery.observationFence) return unavailable();
      const draftResult = await store.getDraft(
        {
          tenantId: input.tenantId,
          repositoryId: delivery.binding.repositoryId,
          issueNumber: delivery.issueNumber,
        },
        signal,
      );
      if (!draftResult || signal.aborted) return unavailable();
      const draft = structuredClone(draftResult);
      const replyBodies = bodies(draft);
      const command = parsePlannerCommand(delivery.commentBody);
      const operation =
        command.kind === 'approve_preview'
          ? 'approve_dry_run'
          : command.kind === 'dry_run'
            ? 'write_dry_run'
            : command.kind === 'help'
              ? 'help'
              : 'unsupported';
      client = createClient(transportBinding(delivery.binding));
      let actorLogin =
        typeof sender.login === 'string' && login.test(sender.login) ? sender.login : 'unresolved';
      let liveCommentHash: string | undefined;
      let liveActorId: number | undefined;
      let permission: 'admin' | 'maintain' | 'write' | 'read' | 'none' = 'none';
      let permissionSource: 'github_live' | 'unresolved' = 'unresolved';
      let permissionCheckedAt = new Date().toISOString();
      try {
        const live = await client.getComment(delivery.commentId, signal);
        liveCommentHash = hash(live.body);
        liveActorId = live.actorId;
        if (
          live.issueNumber === delivery.issueNumber &&
          live.actorType === 'User' &&
          live.actorId === delivery.senderId &&
          delivery.senderId === delivery.commentAuthorId &&
          live.body === delivery.commentBody
        ) {
          const issue = await client.getIssue(delivery.issueNumber, signal);
          if (issue.number !== delivery.issueNumber) return unavailable();
          actorLogin = live.actorLogin;
          const checked = await client.getPermission(actorLogin, live.actorId, signal);
          if (checked.actorId === live.actorId) {
            permission = checked.permission;
            permissionSource = 'github_live';
            permissionCheckedAt = checked.checkedAt;
          }
        }
      } catch {
        // Unknown permission is not reported as a verified GitHub denial.
      }
      if (signal.aborted) return unavailable();
      const decision = await store.recordDecision(
        {
          ...input,
          observationFence: delivery.observationFence,
          commentId: delivery.commentId,
          actorId: delivery.senderId,
          actorLogin,
          command: operation,
          commandHash: hash(
            JSON.stringify(
              command.kind === 'help' ? { kind: 'help', source: delivery.commentBody } : command,
            ),
          ),
          ...(command.kind === 'approve_preview' || command.kind === 'dry_run'
            ? { expectedVersion: command.version, expectedHash: command.hash }
            : {}),
          permission,
          permissionSource,
          permissionCheckedAt,
          ...(liveCommentHash === undefined ? {} : { liveCommentHash }),
          ...(liveActorId === undefined ? {} : { liveActorId }),
          replyBodies,
        },
        signal,
      );
      if (signal.aborted) return unavailable();
      const owner = randomUUID();
      const claimResult = await store.claimReceipt(
        { tenantId: input.tenantId, receiptId: decision.receipt.id, owner, leaseMs: 30_000 },
        signal,
      );
      const claim = structuredClone(claimResult);
      if (claim.mode === 'busy') return signal.aborted ? unavailable() : unavailable('busy');
      if (claim.mode === 'verified')
        return signal.aborted ? unavailable() : verified(claim.receipt);
      mode = claim.mode;
      lease = { tenantId: input.tenantId, receiptId: claim.receipt.id, owner, epoch: claim.epoch };
      if (signal.aborted) throw new PlannerRuntimeError('unavailable');
      const receipt = claim.receipt;
      // This full, bounded inventory is mandatory for uncertainty reconciliation.
      const comments = await client.listComments(receipt.issueNumber, signal);
      const candidates = comments.filter(
        (comment) =>
          comment.appId === receipt.binding.githubAppId && comment.body.includes(receipt.marker),
      );
      if (candidates.length > 1) {
        uncertain = true;
        throw new PlannerRuntimeError('unavailable');
      }
      let remote = candidates[0];
      if (remote) uncertain = true;
      if (remote && (claim.mode !== 'reconcile' || !ownComment(remote, receipt)))
        throw new PlannerRuntimeError('unavailable');
      if (!remote) {
        if (claim.mode === 'reconcile') {
          uncertain = true;
          throw new PlannerRuntimeError('unavailable');
        }
        if (!(await store.authorizeReceipt(lease, signal)) || signal.aborted)
          throw new PlannerRuntimeError('unavailable');
        // A confirmed irreversible intent precedes the only POST. An uncertain
        // beginSend result never grants a network attempt.
        if (!(await store.beginSend(lease, signal))) throw new PlannerRuntimeError('unavailable');
        uncertain = true;
        if (!(await store.authorizeReceipt(lease, signal)) || signal.aborted)
          throw new PlannerRuntimeError('unavailable');
        postStarted = true;
        const created = await client.createComment(receipt.issueNumber, receipt.body, signal);
        if (!ownComment(created, receipt)) throw new PlannerRuntimeError('unavailable');
        remote = await client.getComment(created.id, signal);
        if (remote.id !== created.id || !ownComment(remote, receipt))
          throw new PlannerRuntimeError('unavailable');
      }
      if (signal.aborted) throw new PlannerRuntimeError('unavailable');
      const completed = await store.completeReceipt(
        {
          ...lease,
          remoteAppId: remote.appId!,
          remoteCommentId: remote.id,
          remoteBodyHash: hash(remote.body),
        },
        signal,
      );
      if (signal.aborted) throw new PlannerRuntimeError('unavailable');
      return verified(completed);
    } catch (error) {
      if (lease) {
        try {
          const cleanupSignal = AbortSignal.timeout(2000);
          if (!postStarted && uncertain && mode === 'send')
            await store.resolveNoEffect(
              { ...lease, reason: 'not_dispatched', delayMs: 0 },
              cleanupSignal,
            );
          else if (
            postStarted &&
            error instanceof PlannerTransportError &&
            error.reason === 'rate_limited' &&
            error.retryAfterMs !== undefined
          )
            await store.resolveNoEffect(
              { ...lease, reason: 'rate_limited', delayMs: Math.ceil(error.retryAfterMs) },
              cleanupSignal,
            );
          else if (!postStarted && !uncertain && mode === 'send')
            await store.releaseBeforeSend(lease, cleanupSignal);
          else await store.markUncertain(lease, cleanupSignal);
        } catch {
          // The confirmed sending intent still forces reconciliation on replay.
        }
      }
      return unavailable(
        uncertain || postStarted || mode === 'reconcile' ? 'uncertain' : 'unavailable',
      );
    } finally {
      client?.close();
    }
  }

  function bounded<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    callerSignal?: AbortSignal,
  ): Promise<T> {
    if (closed || active.size >= 4) return Promise.reject(new PlannerRuntimeError('unavailable'));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    timer.unref();
    const signal = callerSignal
      ? AbortSignal.any([controller.signal, callerSignal])
      : controller.signal;
    // Publish ownership before invoking a trusted dependency, including one that
    // synchronously triggers shutdown from a test or server lifecycle callback.
    const work: Promise<T> = Promise.resolve()
      .then(() => operation(signal))
      .finally(() => {
        clearTimeout(timer);
        active.delete(work);
      });
    active.set(work, controller);
    return work;
  }

  return Object.freeze({
    process(
      input: Readonly<{ tenantId: string; referenceId: string }>,
      callerSignal?: AbortSignal,
    ): Promise<PlannerProcessResult> {
      if (closed || !input) return Promise.resolve(unavailable());
      let snapshot: Readonly<{ tenantId: string; referenceId: string }>;
      try {
        snapshot = Object.freeze({ tenantId: input.tenantId, referenceId: input.referenceId });
      } catch {
        return Promise.resolve(unavailable());
      }
      if (
        !allowed(snapshot.tenantId) ||
        typeof snapshot.referenceId !== 'string' ||
        !uuid.test(snapshot.referenceId)
      )
        return Promise.resolve(unavailable());
      if (active.size >= 4) return Promise.resolve(unavailable('busy'));
      return bounded((signal) => execute(snapshot, signal), callerSignal).catch(() =>
        unavailable(),
      );
    },
    async putPreview(
      input: Readonly<{
        tenantId: string;
        repositoryId: string;
        issueNumber: number;
        previewText: string;
      }>,
      signal?: AbortSignal,
    ) {
      if (closed || !input) throw new PlannerRuntimeError('invalid_input');
      let snapshot: Readonly<{
        tenantId: string;
        repositoryId: string;
        issueNumber: number;
        previewText: string;
      }>;
      try {
        snapshot = Object.freeze({
          tenantId: input.tenantId,
          repositoryId: input.repositoryId,
          issueNumber: input.issueNumber,
          previewText: input.previewText,
        });
      } catch {
        throw new PlannerRuntimeError('invalid_input');
      }
      if (
        !allowed(snapshot.tenantId) ||
        typeof snapshot.repositoryId !== 'string' ||
        !uuid.test(snapshot.repositoryId) ||
        !Number.isSafeInteger(snapshot.issueNumber) ||
        snapshot.issueNumber < 1
      )
        throw new PlannerRuntimeError('invalid_input');
      const preview = parsePreviewText(snapshot.previewText);
      const draft = await bounded(async (operationSignal) => {
        if (operationSignal.aborted) throw new PlannerRuntimeError('unavailable');
        const saved = await store.putPreview(
          {
            tenantId: snapshot.tenantId,
            repositoryId: snapshot.repositoryId,
            issueNumber: snapshot.issueNumber,
            documentJson: preview.canonicalJson,
            contentHash: preview.hash,
          },
          operationSignal,
        );
        if (operationSignal.aborted) throw new PlannerRuntimeError('unavailable');
        return saved;
      }, signal);
      return Object.freeze({
        status: 'unverified_preview_stored' as const,
        sessionId: draft.sessionId,
        version: draft.version,
        hash: draft.contentHash,
        plannerWrites: false as const,
      });
    },
    async registerInterviewRound(
      input: Readonly<{
        tenantId: string;
        repositoryId: string;
        issueNumber: number;
        roundText: string;
      }>,
      signal?: AbortSignal,
    ) {
      let snapshot: typeof input;
      let round: RoundImport;
      try {
        snapshot = Object.freeze({
          tenantId: input.tenantId,
          repositoryId: input.repositoryId,
          issueNumber: input.issueNumber,
          roundText: input.roundText,
        });
        if (
          !allowed(snapshot.tenantId) ||
          !uuid.test(snapshot.repositoryId) ||
          !Number.isSafeInteger(snapshot.issueNumber) ||
          snapshot.issueNumber < 1 ||
          typeof snapshot.roundText !== 'string' ||
          Buffer.byteLength(snapshot.roundText, 'utf8') > 262144
        )
          throw new Error('invalid');
        round = JSON.parse(snapshot.roundText) as RoundImport;
        if (
          !round ||
          typeof round !== 'object' ||
          typeof round.body !== 'string' ||
          !Number.isSafeInteger(round.commentId) ||
          round.commentId < 1 ||
          !Array.isArray(round.questions) ||
          !Array.isArray(round.engagements)
        )
          throw new Error('invalid');
      } catch {
        throw new PlannerRuntimeError('invalid_input');
      }
      return bounded(async (operationSignal) => {
        if (operationSignal.aborted) throw new PlannerRuntimeError('unavailable');
        const draft = await store.getDraft(snapshot, operationSignal);
        if (!draft || operationSignal.aborted) throw new PlannerRuntimeError('unavailable');
        const barrier = await store.beginInterviewRegistration(
          {
            tenantId: snapshot.tenantId,
            repositoryId: snapshot.repositoryId,
            issueNumber: snapshot.issueNumber,
            commentId: round.commentId,
          },
          operationSignal,
        );
        if (operationSignal.aborted) throw new PlannerRuntimeError('unavailable');
        const client = createClient(transportBinding(draft.binding));
        try {
          const issue = await client.getIssue(snapshot.issueNumber, operationSignal);
          const live = await client.getComment(round.commentId, operationSignal);
          if (
            operationSignal.aborted ||
            issue.number !== snapshot.issueNumber ||
            live.id !== round.commentId ||
            live.issueNumber !== snapshot.issueNumber ||
            live.actorType !== 'Bot' ||
            live.appId !== draft.binding.githubAppId
          )
            throw new PlannerRuntimeError('unavailable');
          if (live.body !== round.body) throw new PlannerRuntimeError('registration_conflict');
          const verifiedAt = new Date().toISOString();
          const saved = await store
            .registerInterviewRound(
              {
                tenantId: snapshot.tenantId,
                repositoryId: snapshot.repositoryId,
                issueNumber: snapshot.issueNumber,
                sessionKey: round.sessionKey,
                roundLimit: round.roundLimit,
                roundNumber: round.roundNumber,
                commentId: round.commentId,
                registrationFence: barrier.registrationFence,
                body: round.body,
                questions: round.questions,
                engagements: round.engagements,
                bodyHash: hash(round.body),
                liveCommentHash: hash(live.body),
                liveAppId: live.appId,
                liveActorId: live.actorId,
                verifiedAt,
              },
              operationSignal,
            )
            .catch((error: unknown) => {
              if (record(error).reason === 'conflict')
                throw new PlannerRuntimeError('registration_conflict');
              throw error;
            });
          if (operationSignal.aborted) throw new PlannerRuntimeError('unavailable');
          return Object.freeze({
            status: 'interview_round_registered' as const,
            roundId: saved.roundId,
            plannerWrites: false as const,
          });
        } finally {
          client.close();
        }
      }, signal);
    },
    async close() {
      closed = true;
      for (const controller of active.values()) controller.abort();
      await Promise.allSettled([...active.keys()]);
    },
  });
}

export type PlannerProcessor = ReturnType<typeof createPlannerProcessor>;
