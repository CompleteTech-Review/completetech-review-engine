import {
  calculateSnapshotReviewUnitsV1,
  type ReviewQuoteDiffFile,
  type ReviewUnitCalculationV1,
} from '@ctr/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { verifiedPrincipal, type VerifiedPrincipal } from './authorization.js';

interface Selectors {
  readonly repositoryId: string;
  readonly headSha: string;
  readonly preset: string;
}

type Target = Selectors & Pick<VerifiedPrincipal, 'tenantId' | 'actor'>;
interface Snapshot extends Target {
  readonly snapshotId: string;
  readonly currentHeadSha: string;
  readonly files: readonly ReviewQuoteDiffFile[];
  readonly presetDepthFactor: number;
}
interface Quote extends Target, ReviewUnitCalculationV1 {
  readonly snapshotId: string;
}
interface Estimate extends Quote {
  readonly expectedCostMicros: number;
  readonly currency: string;
}

export interface ReviewQuotePorts {
  /** Verify current actor, repository permission, head, preset and CSRF on each call. */
  authorize(request: FastifyRequest, target: Target): Promise<boolean>;
  /** Read the authoritative admission snapshot, current head and factor together. */
  resolveInputs(target: Target, signal: AbortSignal): Promise<Snapshot | null>;
  /** Return an estimate bound to the exact calculation, without reserving anything. */
  estimate(quote: Quote, signal: AbortSignal): Promise<Estimate | null>;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function selectors(body: unknown): Selectors | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  const keys = Object.keys(body);
  if (
    keys.length !== 3 ||
    !keys.every((key) => ['repositoryId', 'headSha', 'preset'].includes(key))
  )
    return;
  const { repositoryId, headSha, preset } = body as Record<string, unknown>;
  if (
    typeof repositoryId !== 'string' ||
    !uuid.test(repositoryId) ||
    typeof headSha !== 'string' ||
    !/^[0-9a-f]{40}$/.test(headSha) ||
    typeof preset !== 'string' ||
    preset.length > 63 ||
    !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(preset)
  )
    return;
  return { repositoryId, headSha, preset };
}

function sameTarget(a: Target, b: Target): boolean {
  const actor = b.actor;
  return (
    a.tenantId === b.tenantId &&
    a.actor.type === actor.type &&
    a.actor.id === actor.id &&
    a.repositoryId === b.repositoryId &&
    a.headSha === b.headSha &&
    a.preset === b.preset
  );
}

function sameQuote(a: Quote, b: Quote): boolean {
  return (
    sameTarget(a, b) &&
    a.snapshotId === b.snapshotId &&
    a.formulaVersion === b.formulaVersion &&
    a.presetDepthFactor === b.presetDepthFactor &&
    Object.is(a.additions, b.additions) &&
    Object.is(a.deletions, b.deletions) &&
    Object.is(a.reviewUnits, b.reviewUnits)
  );
}

async function readQuote(
  ports: ReviewQuotePorts,
  target: Target,
  signal: AbortSignal,
): Promise<Quote | null> {
  const snapshot = await ports.resolveInputs(target, signal);
  signal.throwIfAborted();
  if (!snapshot || !sameTarget(target, snapshot)) throw new Error('Unbound snapshot');
  if (snapshot.currentHeadSha !== target.headSha) return null;
  const { snapshotId, files, presetDepthFactor } = snapshot;
  if (typeof snapshotId !== 'string' || !uuid.test(snapshotId) || !Array.isArray(files))
    throw new Error('Invalid snapshot');
  const calculation = calculateSnapshotReviewUnitsV1(files, presetDepthFactor);
  return Object.freeze({ ...target, snapshotId, ...calculation });
}

export function registerReviewQuote(app: FastifyInstance, ports: ReviewQuotePorts): void {
  app.post(
    '/review-runs/quote',
    {
      logLevel: 'silent',
      bodyLimit: 1024,
      handlerTimeout: 30_000,
      config: {
        authorization: {
          kind: 'protected',
          action: 'session',
          target: (request) => ({
            tenantId:
              typeof request.headers['x-tenant-id'] === 'string'
                ? request.headers['x-tenant-id']
                : '',
            scope: 'tenant',
          }),
        },
      },
      errorHandler: (_error, request, reply) => {
        if (request.signal.aborted) return reply.code(503).send({ error: 'quote_unavailable' });
        return reply.code(400).send({ error: 'invalid_request' });
      },
    },
    async (request, reply) => {
      const selection = selectors(request.body);
      if (!selection || request.url.includes('?'))
        return reply.code(400).send({ error: 'invalid_request' });
      const principal = verifiedPrincipal(request);
      if (!principal || principal.tenantId !== request.headers['x-tenant-id'])
        return reply.code(403).send({ error: 'access_denied' });

      const target = Object.freeze({
        ...selection,
        tenantId: principal.tenantId,
        actor: principal.actor,
      });
      const { signal } = request;
      const unavailable = () => reply.code(503).send({ error: 'quote_unavailable' });
      const stale = () => reply.code(409).send({ error: 'quote_stale' });
      try {
        if ((await ports.authorize(request, target)) !== true)
          return reply.code(403).send({ error: 'access_denied' });
        signal.throwIfAborted();
        const quote = await readQuote(ports, target, signal);
        if (!quote) return stale();

        const estimate = await ports.estimate(quote, signal);
        signal.throwIfAborted();
        if (!estimate || !sameQuote(quote, estimate)) return unavailable();
        const { expectedCostMicros, currency } = estimate;
        if (
          !Number.isSafeInteger(expectedCostMicros) ||
          expectedCostMicros < 0 ||
          Object.is(expectedCostMicros, -0) ||
          typeof currency !== 'string' ||
          !/^[A-Z]{3}$/.test(currency)
        )
          return unavailable();

        // An estimate can outlive permission, a push or a change in preset policy.
        if ((await ports.authorize(request, target)) !== true)
          return reply.code(403).send({ error: 'access_denied' });
        signal.throwIfAborted();
        const current = await readQuote(ports, target, signal);
        if (!current || !sameQuote(quote, current)) return stale();
        const { snapshotId, formulaVersion, additions, deletions, presetDepthFactor, reviewUnits } =
          quote;
        return reply.header('cache-control', 'no-store').send({
          ...selection,
          snapshotId,
          formulaVersion,
          additions,
          deletions,
          presetDepthFactor,
          reviewUnits,
          expectedCostMicros,
          currency,
        });
      } catch {
        return unavailable();
      }
    },
  );
}
