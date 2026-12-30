import { createHash, randomUUID } from 'node:crypto';
import {
  checkProviderRequest,
  normalizeProviderError,
  parseStructuredOutput,
  ProviderError,
  ProviderErrorKindSchema,
  ProviderUsageSchema,
  type ProviderAdapter,
  type ProviderRequest,
  type ProviderResponse,
} from '@ctr/core';
import { checkConnectorTermsForEnablement } from '@ctr/review';
import {
  probeProviderCapabilities,
  probeProviderCapabilitiesWithCompletion,
  trackProviderCleanup,
  type ProviderCapabilityProbe,
} from '@ctr/provider-runtime';
import type {
  ModelRegistryStore,
  RegistryConnectionRecord,
  RegistryModelReference,
  RegistryProviderId,
  RegistrySelection,
  TrackTransactionCompletion,
} from '@ctr/db';
import { RegistryRuntimeError } from './runtime-error.js';

export {
  RegistryRuntimeError,
  type RegistryFailure,
  type RegistryProviderFailure,
} from './runtime-error.js';

/** Trusted deployment binding; never construct from request fields or registry JSON. */
export interface ApprovedRegistryProvider {
  readonly providerId: RegistryProviderId;
  readonly endpointOrigin: string;
  readonly requiresCredential: boolean;
  /** Trusted deployment contract identity; registry/request fields cannot choose it. */
  readonly activationContract?: { readonly version: string; readonly sha256: string };
  /** Source-qualified model policy, never a registry/request qualification flag. */
  readonly modelProfile?: (modelAlias: string) => Readonly<RegistryModelProfile> | undefined;
  readonly createAdapter: (
    connection: RegistryConnectionRecord,
    credential: string | undefined,
    signal: AbortSignal,
    context: RegistryProviderCallContext,
  ) => Promise<ProviderAdapter>;
}

export interface RegistryModelProfile {
  readonly profile: string;
  readonly modelId: string;
}

export interface RegistryProviderCallContext {
  readonly tenantId: string;
  readonly reference: Readonly<RegistryModelReference>;
  /** The adapter calls this immediately before each network request. */
  readonly authorize: (signal: AbortSignal) => Promise<void>;
}

/** Trusted tenant-scoped lookup; implementations must verify ownership before reading. */
export interface TenantCredentialRequest {
  readonly tenantId: string;
  readonly connectionId: string;
  readonly connectionVersion: number;
  readonly reference: string;
  readonly signal: AbortSignal;
}

export interface RegistryRuntimeOptions {
  readonly store: ModelRegistryStore;
  readonly providers: readonly ApprovedRegistryProvider[];
  readonly resolveCredential: (reference: string, signal: AbortSignal) => Promise<string>;
  /** When present, this is the exclusive credential path for every invocation and probe. */
  readonly resolveTenantCredential?: (request: TenantCredentialRequest) => Promise<string>;
  /** Bounded operation deadline, including registry reads and credential resolution. */
  readonly timeoutMs?: number;
}

export type RegistryInvocation<T = never> = Omit<ProviderRequest<T>, 'model'> & {
  readonly promptCompatibility: 'plain-text/v1' | 'ctr-review/v1';
};

/** The tenant and reference must have been authorized by the server/operator. */
export class RegistryRuntime {
  private readonly providers = new Map<RegistryProviderId, ApprovedRegistryProvider>();
  private readonly timeoutMs: number;

  constructor(private readonly options: RegistryRuntimeOptions) {
    const requestedTimeoutMs = options.timeoutMs;
    this.timeoutMs = requestedTimeoutMs === undefined ? 5000 : requestedTimeoutMs;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 100 || this.timeoutMs > 30_000)
      throw new RegistryRuntimeError('invalid_request');
    for (const provider of options.providers) {
      if (this.providers.has(provider.providerId))
        throw new RegistryRuntimeError('invalid_request');
      this.providers.set(
        provider.providerId,
        Object.freeze({
          ...provider,
          ...(provider.activationContract === undefined
            ? {}
            : { activationContract: Object.freeze({ ...provider.activationContract }) }),
        }),
      );
    }
  }

  async invoke<T = never>(
    tenantId: string,
    reference: RegistryModelReference,
    input: RegistryInvocation<T>,
    signal?: AbortSignal,
  ): Promise<ProviderResponse<T>> {
    return this.bounded(signal, async (operationSignal) => {
      reference = Object.freeze({
        modelId: reference.modelId,
        modelVersion: reference.modelVersion,
      });
      const selection = await this.load(tenantId, reference, operationSignal);
      const provider = this.binding(selection);
      await this.authorize(tenantId, selection, provider, operationSignal);
      const request = this.request(selection, input);
      let checked;
      try {
        checked = checkProviderRequest(
          provider.providerId,
          selection.model.capabilities,
          request,
          'invoke',
        );
      } catch {
        throw new RegistryRuntimeError('invalid_request');
      }
      const admittedRequest: ProviderRequest<T> = {
        model: request.model,
        messages: request.messages,
        maxOutputTokens: request.maxOutputTokens,
        ...(checked === undefined ? {} : { structuredOutput: checked }),
      };
      const adapter = await this.approvedAdapter(
        tenantId,
        reference,
        selection,
        provider,
        operationSignal,
        true,
      );
      let response: ProviderResponse<T>;
      try {
        response = await adapter.invoke(admittedRequest, { signal: operationSignal });
      } catch (error) {
        this.active(operationSignal);
        throw this.providerError(provider.providerId, error);
      }
      this.active(operationSignal);
      // The adapter owns its response object. Read each field once before validation or
      // awaiting schema parsing, so later mutations cannot replace validated values.
      let snapshot: Omit<ProviderResponse<T>, 'output'>;
      try {
        const usage = ProviderUsageSchema.parse(response.usage);
        snapshot = {
          provider: response.provider,
          model: response.model,
          text: response.text,
          finishReason: response.finishReason,
          usage,
        };
      } catch {
        throw new RegistryRuntimeError('output_invalid');
      }
      if (
        snapshot.provider !== provider.providerId ||
        snapshot.model !== selection.model.modelAlias ||
        typeof snapshot.text !== 'string' ||
        Buffer.byteLength(snapshot.text) > 2_000_000 ||
        (snapshot.finishReason !== 'stop' && snapshot.finishReason !== 'length') ||
        snapshot.usage.outputTokens > request.maxOutputTokens!
      )
        throw new RegistryRuntimeError('output_invalid');
      let output: T | undefined;
      try {
        output =
          checked === undefined
            ? undefined
            : await parseStructuredOutput(provider.providerId, checked.schema, snapshot.text);
      } catch {
        throw new RegistryRuntimeError('output_invalid');
      }
      this.active(operationSignal);
      return { ...snapshot, output };
    });
  }

  /** Explicit operator probe; two potential inference requests, never automatic activation. */
  probe(
    tenantId: string,
    reference: RegistryModelReference,
    signal?: AbortSignal,
  ): Promise<ProviderCapabilityProbe & { readonly receiptId: string }> {
    const { result, completion } = this.runProbe(tenantId, reference, signal, 'operator');
    // Operator callers only receive the deadline-bound result.
    void completion.catch(() => {});
    return result;
  }

  /** The result is deadline-bound; completion also waits for underlying work to settle. */
  probeWithCompletion(
    tenantId: string,
    reference: RegistryModelReference,
    signal?: AbortSignal,
  ): {
    result: Promise<ProviderCapabilityProbe & { readonly receiptId: string }>;
    completion: Promise<void>;
  } {
    return this.runProbe(tenantId, reference, signal, 'scheduled');
  }

  /** Hold the connection-test slot until both registry and provider work settle. */
  async probeForConnectionTest(
    tenantId: string,
    reference: RegistryModelReference,
    signal?: AbortSignal,
  ): Promise<ProviderCapabilityProbe & { readonly receiptId: string }> {
    const { result, completion } = this.runProbe(tenantId, reference, signal, 'connection');
    try {
      return await result;
    } finally {
      await completion;
    }
  }

  private runProbe(
    tenantId: string,
    reference: RegistryModelReference,
    signal: AbortSignal | undefined,
    mode: 'operator' | 'scheduled' | 'connection',
  ) {
    let drain: (() => Promise<void>) | undefined;
    let cleanupFailed = false;
    const registryWork: Promise<void>[] = [];
    const trackCompletion: TrackTransactionCompletion = (work) => {
      registryWork.push(
        work.catch(() => {
          cleanupFailed = true;
        }),
      );
    };
    const { result, completion } = this.boundedOperation(signal, async (operationSignal) => {
      // Connection tests retain the configured transport and its routing policy.
      if (mode === 'connection') drain = trackProviderCleanup(operationSignal);
      reference = Object.freeze({
        modelId: reference.modelId,
        modelVersion: reference.modelVersion,
      });
      const selection = await this.load(
        tenantId,
        reference,
        operationSignal,
        false,
        trackCompletion,
      );
      const provider = this.binding(selection);
      if (
        !selection.model.capabilities.streaming ||
        !selection.model.capabilities.structuredOutput ||
        selection.model.maxOutputTokens < 64
      )
        throw new RegistryRuntimeError('unsupported');
      const adapter = await this.approvedAdapter(
        tenantId,
        reference,
        selection,
        provider,
        operationSignal,
        false,
        trackCompletion,
      );
      const receiptId = randomUUID();
      let receipt: ProviderCapabilityProbe;
      try {
        const alias = selection.model.modelAlias;
        if (mode === 'scheduled') {
          const probe = probeProviderCapabilitiesWithCompletion(adapter, alias, operationSignal);
          trackCompletion(probe.completion);
          receipt = await probe.result;
        } else {
          receipt = await probeProviderCapabilities(adapter, alias, operationSignal);
        }
      } catch (error) {
        this.active(operationSignal);
        const checkedAt = new Date();
        await this.options.store.recordProbe(
          tenantId,
          {
            ...reference,
            id: receiptId,
            outcome: 'failed',
            checkedAt: checkedAt.toISOString(),
            usage: null,
          },
          operationSignal,
          trackCompletion,
        );
        throw this.providerError(provider.providerId, error);
      }
      this.active(operationSignal);
      const checkedAt = new Date(receipt.checkedAt);
      await this.options.store.recordProbe(
        tenantId,
        {
          ...reference,
          id: receiptId,
          outcome: 'passed',
          checkedAt: checkedAt.toISOString(),
          usage: receipt.usage,
        },
        operationSignal,
        trackCompletion,
      );
      this.active(operationSignal);
      return { ...receipt, receiptId };
    });
    return {
      result,
      completion: completion.then(async () => {
        await drain?.();
        // Dispatch admission can register database work during an adapter call.
        while (registryWork.length) await Promise.all(registryWork.splice(0));
        if (cleanupFailed) throw new RegistryRuntimeError('unavailable');
      }),
    };
  }

  private async approvedAdapter(
    tenantId: string,
    reference: RegistryModelReference,
    selection: RegistrySelection,
    provider: ApprovedRegistryProvider,
    signal: AbortSignal,
    requireHealth: boolean,
    ...tracking: [trackCompletion?: TrackTransactionCompletion]
  ): Promise<ProviderAdapter> {
    await this.authorize(tenantId, selection, provider, signal);
    this.active(signal);
    let credential: string | undefined;
    if (provider.requiresCredential) {
      // Re-read immediately before credential access; independent stores cannot make
      // this check atomic with the resolver. Later dispatch checks remain required.
      const current = await this.load(tenantId, reference, signal, requireHealth, ...tracking);
      const currentProvider = this.binding(current);
      if (this.definition(current) !== this.definition(selection) || currentProvider !== provider)
        throw new RegistryRuntimeError('unavailable');
      await this.authorize(tenantId, current, currentProvider, signal);
      this.active(signal);
      try {
        credential = this.options.resolveTenantCredential
          ? await this.options.resolveTenantCredential({
              tenantId,
              connectionId: selection.connection.id,
              connectionVersion: selection.connection.version,
              reference: selection.connection.vaultReference,
              signal,
            })
          : await this.options.resolveCredential(selection.connection.vaultReference, signal);
      } catch {
        this.active(signal);
        throw new RegistryRuntimeError('credentials_unavailable');
      }
      if (typeof credential !== 'string' || credential.length < 1 || credential.length > 16_384)
        throw new RegistryRuntimeError('credentials_unavailable');
      if (this.options.resolveTenantCredential) {
        // Tenant lookups can await an external vault. Re-admit before adapter access.
        const afterLookup = await this.load(
          tenantId,
          reference,
          signal,
          requireHealth,
          ...tracking,
        );
        await this.authorize(tenantId, afterLookup, this.binding(afterLookup), signal);
        if (this.definition(afterLookup) !== this.definition(selection))
          throw new RegistryRuntimeError('unavailable');
      }
    }
    this.active(signal);
    let adapter: ProviderAdapter;
    try {
      adapter = await provider.createAdapter(
        selection.connection,
        credential,
        signal,
        Object.freeze({
          tenantId,
          reference: Object.freeze({ ...reference }),
          authorize: async (networkSignal: AbortSignal) => {
            const combined = AbortSignal.any([signal, networkSignal]);
            const current = await this.load(
              tenantId,
              reference,
              combined,
              requireHealth,
              ...tracking,
            );
            await this.authorize(tenantId, current, this.binding(current), combined);
          },
        }),
      );
    } catch {
      this.active(signal);
      throw new RegistryRuntimeError('invocation_failed');
    }
    this.active(signal);
    if (
      adapter.provider !== provider.providerId ||
      (selection.model.capabilities.streaming && !adapter.capabilities.streaming) ||
      (selection.model.capabilities.structuredOutput && !adapter.capabilities.structuredOutput)
    )
      throw new RegistryRuntimeError('identity_mismatch');
    // A resolver/factory may await remote services. Re-admit immediately before invocation.
    const latest = await this.load(tenantId, reference, signal, requireHealth, ...tracking);
    await this.authorize(tenantId, latest, this.binding(latest), signal);
    if (this.definition(latest) !== this.definition(selection))
      throw new RegistryRuntimeError('unavailable');
    this.active(signal);
    return adapter;
  }

  private definition(selection: RegistrySelection): string {
    const { connection, model } = selection;
    return JSON.stringify([
      connection.id,
      connection.version,
      connection.providerId,
      connection.endpointOrigin,
      connection.vaultReference,
      connection.providerFingerprint,
      model.id,
      model.version,
      model.connectionId,
      model.connectionVersion,
      model.modelAlias,
      model.capabilities.streaming,
      model.capabilities.structuredOutput,
      model.contextWindow,
      model.maxOutputTokens,
      model.promptCompatibility,
    ]);
  }

  private providerError(provider: RegistryProviderId, error: unknown): RegistryRuntimeError {
    try {
      const candidate = normalizeProviderError(provider, error);
      const parsed = ProviderErrorKindSchema.safeParse(candidate.kind);
      const kind = parsed.success ? parsed.data : 'unknown';
      const status = candidate.statusCode;
      const statusCode =
        typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
          ? status
          : undefined;
      const safe = new ProviderError({
        provider,
        kind,
        ...(statusCode === undefined ? {} : { statusCode }),
      });
      return new RegistryRuntimeError(kind === 'cancelled' ? 'cancelled' : 'invocation_failed', {
        kind,
        retryable: safe.retryable,
        statusCode,
      });
    } catch {
      return new RegistryRuntimeError('invocation_failed', {
        kind: 'unknown',
        retryable: false,
        statusCode: undefined,
      });
    }
  }

  private async load(
    tenantId: string,
    reference: RegistryModelReference,
    signal: AbortSignal,
    requireHealth = true,
    ...tracking: [trackCompletion?: TrackTransactionCompletion]
  ): Promise<RegistrySelection> {
    this.active(signal);
    let selection: RegistrySelection | undefined;
    try {
      selection = await this.options.store.getSelection(tenantId, reference, signal, ...tracking);
    } catch {
      this.active(signal);
      throw new RegistryRuntimeError('unavailable');
    }
    this.active(signal);
    if (!selection) throw new RegistryRuntimeError('unavailable');
    if (
      selection.model.id !== reference.modelId ||
      selection.model.version !== reference.modelVersion ||
      selection.model.connectionId !== selection.connection.id ||
      selection.model.connectionVersion !== selection.connection.version
    )
      throw new RegistryRuntimeError('identity_mismatch');
    if (selection.connection.revoked) throw new RegistryRuntimeError('revoked');
    if (!selection.connection.enabled || !selection.model.enabled)
      throw new RegistryRuntimeError('disabled');
    const { status, checkedAt, validUntil } = selection.model.health;
    const now = Date.now();
    const start = checkedAt === null ? NaN : Date.parse(checkedAt);
    const end = validUntil === null ? NaN : Date.parse(validUntil);
    if (
      requireHealth &&
      (status !== 'healthy' ||
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        start > now + 5000 ||
        end <= now ||
        end <= start ||
        end - start > 300_000)
    )
      throw new RegistryRuntimeError('unhealthy');
    return selection;
  }

  private binding(selection: RegistrySelection): ApprovedRegistryProvider {
    const { providerId, endpointOrigin, providerFingerprint } = selection.connection;
    const expected = `sha256:${createHash('sha256').update(`ctr-independent-provider/v1:${providerId}`).digest('hex')}`;
    const provider = this.providers.get(providerId);
    if (!provider) throw new RegistryRuntimeError('unsupported');
    if (providerFingerprint !== expected || provider.endpointOrigin !== endpointOrigin)
      throw new RegistryRuntimeError('identity_mismatch');
    if (providerId !== 'mock') {
      let profile: Readonly<RegistryModelProfile> | undefined;
      try {
        profile = provider.modelProfile?.(selection.model.modelAlias);
      } catch {
        throw new RegistryRuntimeError('unsupported');
      }
      if (
        !profile ||
        profile.modelId !== selection.model.modelAlias ||
        typeof profile.profile !== 'string' ||
        !profile.profile.length ||
        profile.profile.length > 128
      )
        throw new RegistryRuntimeError('unsupported');
    }
    return provider;
  }

  private async authorize(
    tenantId: string,
    selection: RegistrySelection,
    provider: ApprovedRegistryProvider,
    signal: AbortSignal,
  ): Promise<void> {
    this.active(signal);
    const contract = provider.activationContract;
    const decision = await checkConnectorTermsForEnablement(
      { tenantId, connectorId: selection.connection.id },
      {
        readConnector: async () => ({
          tenantId,
          connectorId: selection.connection.id,
          provider: provider.providerId,
          sourcing: provider.providerId === 'mock' ? 'self_hosted' : 'managed',
          termsVersion: contract?.version ?? 'mock-local/v1',
          revision: String(selection.connection.version),
        }),
        readTermsReview: async () => null,
        now: Date.now,
      },
    );
    this.active(signal);
    if (!decision.allowed) throw new RegistryRuntimeError('terms_not_current');
    // The subscription preflight deliberately does not grant managed API activation.
    if (provider.providerId === 'mock') return;
    if (
      !provider.requiresCredential ||
      !contract ||
      !/^[a-z0-9][a-z0-9._/-]{0,63}$/.test(contract.version) ||
      !/^sha256:[a-f0-9]{64}$/.test(contract.sha256)
    )
      throw new RegistryRuntimeError('terms_not_current');
    const review = selection.activationReview;
    const now = Date.now();
    const start = review === null || review === undefined ? NaN : Date.parse(review.reviewedAt);
    const end = review === null || review === undefined ? NaN : Date.parse(review.expiresAt);
    if (
      !review ||
      review.tenantId !== tenantId ||
      review.connectionId !== selection.connection.id ||
      review.connectionVersion !== selection.connection.version ||
      review.providerFingerprint !== selection.connection.providerFingerprint ||
      review.contractVersion !== contract.version ||
      review.contractSha256 !== contract.sha256 ||
      review.decision !== 'approved' ||
      review.revokedAt !== null ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start > now ||
      end <= now ||
      end <= start ||
      end - start > 90 * 24 * 60 * 60 * 1000
    )
      throw new RegistryRuntimeError('terms_not_current');
  }

  private request<T>(
    selection: RegistrySelection,
    input: RegistryInvocation<T>,
  ): ProviderRequest<T> {
    if (!input || input.promptCompatibility !== selection.model.promptCompatibility)
      throw new RegistryRuntimeError('invalid_request');
    const suppliedMessages = input.messages;
    if (
      !Array.isArray(suppliedMessages) ||
      suppliedMessages.length < 1 ||
      suppliedMessages.length > 128
    )
      throw new RegistryRuntimeError('invalid_request');
    let contentBytes = 0;
    const messages = suppliedMessages.map((message) => {
      if (!message || typeof message !== 'object')
        throw new RegistryRuntimeError('invalid_request');
      const role = message.role;
      const content = message.content;
      if (
        (role !== 'system' && role !== 'user' && role !== 'assistant') ||
        typeof content !== 'string'
      )
        throw new RegistryRuntimeError('invalid_request');
      // Bound both the scan and the eventual serialization allocation. UTF-8
      // content alone is a lower bound; JSON escaping and fields are checked below.
      if (content.length > 1_000_000 || (contentBytes += Buffer.byteLength(content)) > 1_000_000)
        throw new RegistryRuntimeError('invalid_request');
      return Object.freeze({ role, content });
    });
    if (Buffer.byteLength(JSON.stringify(messages)) > 1_000_000)
      throw new RegistryRuntimeError('invalid_request');
    const requestedMaxOutputTokens = input.maxOutputTokens;
    const maxOutputTokens =
      requestedMaxOutputTokens === undefined
        ? selection.model.maxOutputTokens
        : requestedMaxOutputTokens;
    if (
      !Number.isSafeInteger(maxOutputTokens) ||
      maxOutputTokens < 1 ||
      maxOutputTokens > selection.model.maxOutputTokens
    )
      throw new RegistryRuntimeError('invalid_request');
    const structuredOutput = input.structuredOutput;
    return {
      model: selection.model.modelAlias,
      messages: Object.freeze(messages),
      maxOutputTokens,
      ...(structuredOutput === undefined ? {} : { structuredOutput }),
    };
  }

  private active(signal: AbortSignal): void {
    if (signal.aborted)
      throw signal.reason instanceof RegistryRuntimeError
        ? signal.reason
        : new RegistryRuntimeError('cancelled');
  }

  private bounded<T>(
    signal: AbortSignal | undefined,
    operation: (signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    return this.boundedOperation(signal, operation).result;
  }

  private boundedOperation<T>(
    signal: AbortSignal | undefined,
    operation: (signal: AbortSignal) => Promise<T>,
  ): { result: Promise<T>; completion: Promise<void> } {
    const controller = new AbortController();
    let rejectAbort: (reason: RegistryRuntimeError) => void = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      rejectAbort = reject;
    });
    const stop = (reason: 'cancelled' | 'timeout') => {
      const error = new RegistryRuntimeError(reason);
      controller.abort(error);
      rejectAbort(error);
    };
    const abort = () => stop('cancelled');
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => stop('timeout'), this.timeoutMs);
    if (signal?.aborted) abort();
    const work = operation(controller.signal);
    const result = (async () => {
      try {
        return await Promise.race([work, cancelled]);
      } catch (error) {
        if (error instanceof RegistryRuntimeError) throw error;
        throw new RegistryRuntimeError('invocation_failed');
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        // Per-call authorization is never a reusable permit after this operation settles.
        if (!controller.signal.aborted) controller.abort(new RegistryRuntimeError('cancelled'));
      }
    })();
    const completion = work.then(
      () => {},
      () => {},
    );
    return { result, completion };
  }
}
